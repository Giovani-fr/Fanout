// Reels pre-validation tested with tiny synthetic MP4 layouts and canned ffprobe output. No ffprobe, no network.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  checkReelsBasics,
  checkReelsFacts,
  checkReelsLayout,
  factsFromProbe,
  inspectMp4Layout,
  probeVideo,
  REELS_LIMITS,
  validateReelsVideo,
  type VideoFacts,
} from "./video-check";

let dir: string;
before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "fanout-video-"));
});
after(() => rm(dir, { recursive: true, force: true }));

function box(type: string, payload = 8): Buffer {
  const b = Buffer.alloc(8 + payload);
  b.writeUInt32BE(b.length, 0);
  b.write(type, 4, "latin1");
  return b;
}
async function mp4(name: string, types: string[]): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, Buffer.concat(types.map((t) => box(t))));
  return file;
}
const codes = (list: { code: string }[]) => list.map((e) => e.code);

test("basics: MP4 and MOV pass; other containers and big files are refused with a reason", () => {
  assert.deepEqual(checkReelsBasics({ size: 10_000_000, name: "clip.MP4" }).errors, []);
  assert.deepEqual(checkReelsBasics({ size: 10_000_000, name: "clip.mov" }).errors, []);
  assert.deepEqual(codes(checkReelsBasics({ size: 1, name: "clip.webm" }).errors), ["reels_container"]);
  const big = checkReelsBasics({ size: REELS_LIMITS.maxBytes + 1, name: "clip.mp4" });
  assert.deepEqual(codes(big.errors), ["reels_size"]);
  assert.match(big.errors[0].message, /300 MB/);
  assert.deepEqual(checkReelsBasics({ size: REELS_LIMITS.maxBytes, name: "clip.mp4" }).errors, [], "exactly 300 MB is allowed");
});

test("layout: moov before mdat is fine, moov after mdat is an error with the ffmpeg fix", async () => {
  const front = await inspectMp4Layout(await mp4("front.mp4", ["ftyp", "moov", "mdat"]));
  assert.deepEqual(front, { isIsoFile: true, moovBeforeMdat: true });
  assert.deepEqual(checkReelsLayout(front).errors, []);

  const back = await inspectMp4Layout(await mp4("back.mp4", ["ftyp", "mdat", "moov"]));
  assert.equal(back.moovBeforeMdat, false);
  const check = checkReelsLayout(back);
  assert.deepEqual(codes(check.errors), ["reels_moov"]);
  assert.match(check.errors[0].message, /faststart/);
});

test("layout: a file that does not start with ftyp is not MP4/MOV; a truncated one only warns", async () => {
  const junk = path.join(dir, "junk.mp4");
  await writeFile(junk, Buffer.from("this is not a video file at all"));
  const layout = await inspectMp4Layout(junk);
  assert.equal(layout.isIsoFile, false);
  assert.deepEqual(codes(checkReelsLayout(layout).errors), ["reels_container"]);

  const onlyFtyp = checkReelsLayout(await inspectMp4Layout(await mp4("only-ftyp.mp4", ["ftyp"])));
  assert.deepEqual(onlyFtyp.errors, []);
  assert.deepEqual(codes(onlyFtyp.warnings), ["reels_moov_unknown"]);

  const empty = path.join(dir, "empty.mp4");
  await writeFile(empty, "");
  assert.equal((await inspectMp4Layout(empty)).isIsoFile, false);
});

test("layout: 64-bit box sizes and a size-0 final box do not break the walk", async () => {
  const file = path.join(dir, "big-box.mp4");
  const ftyp = box("ftyp");
  const wide = Buffer.alloc(20);
  wide.writeUInt32BE(1, 0);
  wide.write("free", 4, "latin1");
  wide.writeBigUInt64BE(BigInt(wide.length), 8);
  const moov = box("moov");
  const mdat = box("mdat");
  mdat.writeUInt32BE(0, 0); // size 0: until the end of the file
  await writeFile(file, Buffer.concat([ftyp, wide, moov, mdat]));
  assert.equal((await inspectMp4Layout(file)).moovBeforeMdat, true);
});

const GOOD: VideoFacts = {
  durationSeconds: 30,
  video: { codec: "h264", width: 1080, height: 1920, fps: 30, pixFmt: "yuv420p", fieldOrder: "progressive", bitsPerSecond: 8_000_000 },
  audio: { codec: "aac", sampleRate: 44_100, channels: 2 },
};

test("facts: a vertical H.264/AAC video passes with no warnings", () => {
  assert.deepEqual(checkReelsFacts(GOOD), { errors: [], warnings: [] });
});

test("facts: every documented limit is enforced, at the boundary and beyond", () => {
  const withVideo = (v: Partial<NonNullable<VideoFacts["video"]>>): VideoFacts => ({ ...GOOD, video: { ...GOOD.video, ...v } });
  const withAudio = (a: Partial<NonNullable<VideoFacts["audio"]>>): VideoFacts => ({ ...GOOD, audio: { ...GOOD.audio, ...a } });

  assert.deepEqual(codes(checkReelsFacts({ ...GOOD, durationSeconds: 2.9 }).errors), ["reels_duration"]);
  assert.deepEqual(checkReelsFacts({ ...GOOD, durationSeconds: 3 }).errors, []);
  assert.deepEqual(checkReelsFacts({ ...GOOD, durationSeconds: 900 }).errors, []);
  assert.deepEqual(codes(checkReelsFacts({ ...GOOD, durationSeconds: 901 }).errors), ["reels_duration"]);

  assert.deepEqual(codes(checkReelsFacts(withVideo({ codec: "vp9" })).errors), ["reels_video_codec"]);
  assert.deepEqual(checkReelsFacts(withVideo({ codec: "hevc" })).errors, []);
  assert.deepEqual(codes(checkReelsFacts(withVideo({ pixFmt: "yuv444p" })).errors), ["reels_chroma"]);
  assert.deepEqual(checkReelsFacts(withVideo({ pixFmt: "yuvj420p" })).errors, []);
  assert.deepEqual(codes(checkReelsFacts(withVideo({ fieldOrder: "tt" })).errors), ["reels_interlaced"]);

  assert.deepEqual(codes(checkReelsFacts(withVideo({ fps: 15 })).errors), ["reels_fps"]);
  assert.deepEqual(codes(checkReelsFacts(withVideo({ fps: 120 })).errors), ["reels_fps"]);
  assert.deepEqual(checkReelsFacts(withVideo({ fps: 23.976 })).errors, [], "23.976 counts as 23+");
  assert.deepEqual(checkReelsFacts(withVideo({ fps: 59.94 })).errors, []);

  assert.deepEqual(codes(checkReelsFacts(withVideo({ width: 2160, height: 3840 })).errors), ["reels_width"]);
  assert.deepEqual(codes(checkReelsFacts(withVideo({ bitsPerSecond: 30_000_000 })).errors), ["reels_bitrate"]);

  assert.deepEqual(codes(checkReelsFacts(withAudio({ codec: "opus" })).errors), ["reels_audio_codec"]);
  assert.deepEqual(codes(checkReelsFacts(withAudio({ sampleRate: 96_000 })).errors), ["reels_audio_rate"]);
  assert.deepEqual(codes(checkReelsFacts(withAudio({ channels: 6 })).errors), ["reels_audio_channels"]);
});

test("facts: unknown values are not errors; a silent video is fine; non-9:16 only warns", () => {
  assert.deepEqual(checkReelsFacts({ video: { codec: "h264" } }), { errors: [], warnings: [] });
  assert.deepEqual(checkReelsFacts({ ...GOOD, audio: undefined }).errors, []);
  const wide = checkReelsFacts({ ...GOOD, video: { ...GOOD.video, width: 1920, height: 1080 } });
  assert.deepEqual(wide.errors, []);
  assert.deepEqual(codes(wide.warnings), ["reels_aspect_recommended"]);
  assert.deepEqual(codes(checkReelsFacts({ durationSeconds: 10 }).errors), ["reels_no_video"]);
});

const PROBE_JSON = {
  format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "12.5" },
  streams: [
    { codec_type: "video", codec_name: "h264", width: 1080, height: 1920, avg_frame_rate: "30000/1001", pix_fmt: "yuv420p", field_order: "progressive", bit_rate: "9000000" },
    { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2 },
  ],
};

test("ffprobe JSON is read into facts (fractions, strings) and passes the rules", () => {
  const f = factsFromProbe(PROBE_JSON);
  assert.equal(f.durationSeconds, 12.5);
  assert.ok(Math.abs((f.video?.fps ?? 0) - 29.97) < 0.01);
  assert.equal(f.video?.bitsPerSecond, 9_000_000);
  assert.equal(f.audio?.sampleRate, 48_000);
  assert.deepEqual(checkReelsFacts(f), { errors: [], warnings: [] });
  assert.equal(factsFromProbe(null).video, undefined);
});

test("probeVideo passes the file as a plain argument and uses FFPROBE_PATH", async () => {
  process.env.FFPROBE_PATH = "/opt/ffprobe";
  let seen: { command: string; args: string[] } | undefined;
  const facts = await probeVideo("/data/v ideo; rm -rf.mp4", async (command, args) => {
    seen = { command, args };
    return JSON.stringify(PROBE_JSON);
  });
  delete process.env.FFPROBE_PATH;
  assert.equal(seen?.command, "/opt/ffprobe");
  assert.equal(seen?.args.at(-1), "/data/v ideo; rm -rf.mp4", "no shell involved, so the name is never interpreted");
  assert.equal(facts.video?.codec, "h264");
});

test("validateReelsVideo: probe is off by default, and a missing ffprobe only warns", async () => {
  const file = await mp4("ok.mp4", ["ftyp", "moov", "mdat"]);
  let probed = 0;
  const run = async () => {
    probed++;
    return JSON.stringify({ ...PROBE_JSON, format: { duration: "1" } });
  };

  delete process.env.VIDEO_PROBE;
  assert.deepEqual(await validateReelsVideo(file, { run }), { errors: [], warnings: [] });
  assert.equal(probed, 0, "ffprobe is not called unless enabled");

  const withProbe = await validateReelsVideo(file, { probe: true, run });
  assert.deepEqual(codes(withProbe.errors), ["reels_duration"]);

  const missing = await validateReelsVideo(file, {
    probe: true,
    run: async () => {
      throw Object.assign(new Error("spawn ffprobe ENOENT"), { code: "ENOENT" });
    },
  });
  assert.deepEqual(missing.errors, []);
  assert.deepEqual(codes(missing.warnings), ["probe_unavailable"]);
  assert.match(missing.warnings[0].message, /not installed/);
});

test("validateReelsVideo: environment switch, wrong container short-circuits, size is checked on disk", async () => {
  const file = await mp4("env.mp4", ["ftyp", "moov", "mdat"]);
  process.env.VIDEO_PROBE = "ffprobe";
  let probed = 0;
  await validateReelsVideo(file, {
    run: async () => {
      probed++;
      return JSON.stringify(PROBE_JSON);
    },
  });
  delete process.env.VIDEO_PROBE;
  assert.equal(probed, 1);

  const webm = path.join(dir, "clip.webm");
  await writeFile(webm, "x");
  assert.deepEqual(codes((await validateReelsVideo(webm, { probe: true, run: async () => "{}" })).errors), ["reels_container"]);

  const huge = path.join(dir, "huge.mp4");
  await writeFile(huge, Buffer.concat([box("ftyp"), box("moov"), box("mdat")]));
  await truncate(huge, REELS_LIMITS.maxBytes + 1024);
  assert.deepEqual(codes((await validateReelsVideo(huge)).errors), ["reels_size"]);
});
