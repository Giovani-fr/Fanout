import { execFile } from "node:child_process";
import { open, stat } from "node:fs/promises";
import path from "node:path";

/**
 * Pre-validation of a video against the Instagram Reels specification, so a bad file fails on our screen with a
 * clear message instead of minutes later inside Instagram. Source: "Reel Specifications" in the Meta docs
 * (developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media).
 *
 * Two levels:
 *  - always on, no extra software: size, extension and the MP4/MOV layout (is the `moov` atom at the front?);
 *  - optional, off by default: ffprobe reads codecs, frame rate, resolution, duration and audio.
 *    Enable with VIDEO_PROBE=ffprobe (FFPROBE_PATH when it is not on the PATH). The Docker images do not include it.
 * Not checked (cannot be read reliably): edit lists, closed GOP. Instagram still has the last word.
 */
export const REELS_LIMITS = {
  maxBytes: 300 * 1024 * 1024,
  minSeconds: 3,
  maxSeconds: 15 * 60,
  minFps: 23,
  maxFps: 60,
  maxWidth: 1920,
  minAspect: 0.01,
  maxAspect: 10,
  maxVideoBitsPerSecond: 25_000_000,
  maxSampleRate: 48_000,
  maxChannels: 2,
} as const;

export interface VideoProblem {
  code: string;
  message: string;
}

export interface VideoCheck {
  /** The video will be refused by Instagram. */
  errors: VideoProblem[];
  /** Something could not be checked or is not ideal. Does not block publishing. */
  warnings: VideoProblem[];
}

const problem = (code: string, message: string): VideoProblem => ({ code, message });
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`;

/** What the optional probe found. Every field may be missing when the file does not say. */
export interface VideoFacts {
  container?: string;
  durationSeconds?: number;
  video?: {
    codec?: string;
    width?: number;
    height?: number;
    fps?: number;
    pixFmt?: string;
    fieldOrder?: string;
    bitsPerSecond?: number;
  };
  audio?: { codec?: string; sampleRate?: number; channels?: number };
}

// ---------- always-on checks ----------

/** Size and extension. */
export function checkReelsBasics(file: { size: number; name: string }): VideoCheck {
  const errors: VideoProblem[] = [];
  const ext = path.extname(file.name).toLowerCase();
  if (ext !== ".mp4" && ext !== ".mov") {
    errors.push(problem("reels_container", `Instagram Reels accepts MP4 or MOV files, not ${ext || "this file type"}.`));
  }
  if (file.size > REELS_LIMITS.maxBytes) {
    errors.push(problem("reels_size", `The video is ${mb(file.size)}. Instagram Reels accepts up to ${mb(REELS_LIMITS.maxBytes)}.`));
  }
  return { errors, warnings: [] };
}

export interface Mp4Layout {
  /** True when the file starts with an `ftyp` box, as MP4 and MOV files do. */
  isIsoFile: boolean;
  moovBeforeMdat: boolean | null;
}

/** Walks the top-level boxes of an MP4/MOV and tells whether `moov` comes before `mdat`. Reads headers only. */
export async function inspectMp4Layout(file: string): Promise<Mp4Layout> {
  const fh = await open(file, "r");
  try {
    const { size } = await fh.stat();
    const head = Buffer.alloc(16);
    let offset = 0;
    let first = true;
    let moov = -1;
    let mdat = -1;
    for (let i = 0; i < 256 && offset + 8 <= size; i++) {
      const { bytesRead } = await fh.read(head, 0, 16, offset);
      if (bytesRead < 8) break;
      let boxSize = head.readUInt32BE(0);
      const type = head.toString("latin1", 4, 8);
      if (first && type !== "ftyp") return { isIsoFile: false, moovBeforeMdat: null };
      first = false;
      if (type === "moov" && moov < 0) moov = offset;
      if (type === "mdat" && mdat < 0) mdat = offset;
      if (moov >= 0 && mdat >= 0) break;
      if (boxSize === 1) {
        if (bytesRead < 16) break;
        boxSize = Number(head.readBigUInt64BE(8));
      } else if (boxSize === 0) {
        boxSize = size - offset; // runs to the end of the file
      }
      if (boxSize < 8) break; // corrupt: stop rather than loop
      offset += boxSize;
    }
    if (first) return { isIsoFile: false, moovBeforeMdat: null };
    if (moov >= 0 && mdat >= 0) return { isIsoFile: true, moovBeforeMdat: moov < mdat };
    if (moov >= 0) return { isIsoFile: true, moovBeforeMdat: true };
    return { isIsoFile: true, moovBeforeMdat: mdat >= 0 ? false : null };
  } finally {
    await fh.close();
  }
}

export function checkReelsLayout(layout: Mp4Layout): VideoCheck {
  const errors: VideoProblem[] = [];
  const warnings: VideoProblem[] = [];
  if (!layout.isIsoFile) {
    errors.push(problem("reels_container", "This is not a valid MP4 or MOV file. Instagram Reels accepts MP4 or MOV."));
  } else if (layout.moovBeforeMdat === false) {
    errors.push(
      problem(
        "reels_moov",
        "The video's index (moov atom) is at the end of the file, and Instagram needs it at the front. Re-export with \"fast start\" (ffmpeg: -movflags +faststart).",
      ),
    );
  } else if (layout.moovBeforeMdat === null) {
    warnings.push(problem("reels_moov_unknown", "Could not find the video's index (moov atom) in the file."));
  }
  return { errors, warnings };
}

// ---------- optional ffprobe checks ----------

const frameRate = (raw: unknown): number | undefined => {
  if (typeof raw !== "string") return undefined;
  const [n, d] = raw.split("/").map(Number);
  return n > 0 && d > 0 ? n / d : undefined;
};
const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" || typeof v === "number" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/** Reads the JSON printed by `ffprobe -print_format json -show_format -show_streams`. */
export function factsFromProbe(json: unknown): VideoFacts {
  const j = (json ?? {}) as { format?: Record<string, unknown>; streams?: Record<string, unknown>[] };
  const streams = Array.isArray(j.streams) ? j.streams : [];
  const v = streams.find((s) => s.codec_type === "video");
  const a = streams.find((s) => s.codec_type === "audio");
  return {
    container: typeof j.format?.format_name === "string" ? j.format.format_name : undefined,
    durationSeconds: num(j.format?.duration) ?? num(v?.duration),
    video: v && {
      codec: typeof v.codec_name === "string" ? v.codec_name : undefined,
      width: num(v.width),
      height: num(v.height),
      fps: frameRate(v.avg_frame_rate) ?? frameRate(v.r_frame_rate),
      pixFmt: typeof v.pix_fmt === "string" ? v.pix_fmt : undefined,
      fieldOrder: typeof v.field_order === "string" ? v.field_order : undefined,
      bitsPerSecond: num(v.bit_rate),
    },
    audio: a && {
      codec: typeof a.codec_name === "string" ? a.codec_name : undefined,
      sampleRate: num(a.sample_rate),
      channels: num(a.channels),
    },
  };
}

export function checkReelsFacts(f: VideoFacts): VideoCheck {
  const errors: VideoProblem[] = [];
  const warnings: VideoProblem[] = [];
  const L = REELS_LIMITS;

  if (f.durationSeconds !== undefined) {
    if (f.durationSeconds < L.minSeconds) errors.push(problem("reels_duration", `The video is ${f.durationSeconds.toFixed(1)} s long. Reels need at least ${L.minSeconds} seconds.`));
    if (f.durationSeconds > L.maxSeconds) errors.push(problem("reels_duration", `The video is ${Math.round(f.durationSeconds / 60)} min long. Reels can be at most ${L.maxSeconds / 60} minutes.`));
  }

  const v = f.video;
  if (!v) {
    errors.push(problem("reels_no_video", "No video track was found in the file."));
  } else {
    if (v.codec && !["h264", "hevc"].includes(v.codec)) errors.push(problem("reels_video_codec", `Video codec ${v.codec} is not accepted. Use H.264 or HEVC.`));
    if (v.pixFmt && !/^yuvj?420/.test(v.pixFmt)) errors.push(problem("reels_chroma", `Pixel format ${v.pixFmt} is not accepted. Reels need 4:2:0 chroma subsampling (yuv420p).`));
    if (v.fieldOrder && !["progressive", "unknown"].includes(v.fieldOrder)) errors.push(problem("reels_interlaced", "The video is interlaced. Reels need progressive scan."));
    if (v.fps !== undefined && (v.fps < L.minFps - 0.01 || v.fps > L.maxFps + 0.01)) errors.push(problem("reels_fps", `Frame rate ${v.fps.toFixed(2)} fps is outside ${L.minFps}-${L.maxFps} fps.`));
    if (v.width !== undefined && v.width > L.maxWidth) errors.push(problem("reels_width", `The video is ${v.width} px wide. Reels accept up to ${L.maxWidth} px.`));
    if (v.width && v.height) {
      const ratio = v.width / v.height;
      if (ratio < L.minAspect || ratio > L.maxAspect) errors.push(problem("reels_aspect", `Aspect ratio ${ratio.toFixed(2)}:1 is outside ${L.minAspect}:1 to ${L.maxAspect}:1.`));
      else if (Math.abs(ratio - 9 / 16) > 0.02) warnings.push(problem("reels_aspect_recommended", "Instagram recommends 9:16 for Reels. Other shapes may be cropped."));
    }
    if (v.bitsPerSecond !== undefined && v.bitsPerSecond > L.maxVideoBitsPerSecond) errors.push(problem("reels_bitrate", `Video bitrate ${(v.bitsPerSecond / 1e6).toFixed(1)} Mbps is above ${L.maxVideoBitsPerSecond / 1e6} Mbps.`));
  }

  const a = f.audio;
  if (a) {
    if (a.codec && a.codec !== "aac") errors.push(problem("reels_audio_codec", `Audio codec ${a.codec} is not accepted. Use AAC.`));
    if (a.sampleRate !== undefined && a.sampleRate > L.maxSampleRate) errors.push(problem("reels_audio_rate", `Audio sample rate ${a.sampleRate} Hz is above ${L.maxSampleRate} Hz.`));
    if (a.channels !== undefined && a.channels > L.maxChannels) errors.push(problem("reels_audio_channels", `Audio has ${a.channels} channels. Reels accept mono or stereo.`));
  }
  return { errors, warnings };
}

export type Runner = (command: string, args: string[]) => Promise<string>;

const defaultRunner: Runner = (command, args) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 30_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
  });

/** Runs ffprobe. Throws when it is not installed or cannot read the file. */
export async function probeVideo(file: string, run: Runner = defaultRunner): Promise<VideoFacts> {
  const bin = process.env.FFPROBE_PATH || "ffprobe";
  const out = await run(bin, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]);
  return factsFromProbe(JSON.parse(out));
}

const merge = (...parts: VideoCheck[]): VideoCheck => ({
  errors: parts.flatMap((p) => p.errors),
  warnings: parts.flatMap((p) => p.warnings),
});

export interface ValidateOptions {
  /** Defaults to VIDEO_PROBE=ffprobe in the environment. Off unless asked. */
  probe?: boolean;
  run?: Runner;
}

/** Full pre-validation of a file for Instagram Reels. Never throws for a bad video: the problems are returned. */
export async function validateReelsVideo(file: string, opts: ValidateOptions = {}): Promise<VideoCheck> {
  const { size } = await stat(file);
  const basics = checkReelsBasics({ size, name: file });
  // Without a valid container the other checks only add noise.
  if (basics.errors.some((e) => e.code === "reels_container")) return basics;

  const layout = checkReelsLayout(await inspectMp4Layout(file));
  const parts = [basics, layout];

  const probe = opts.probe ?? process.env.VIDEO_PROBE === "ffprobe";
  if (probe && layout.errors.length === 0) {
    try {
      parts.push(checkReelsFacts(await probeVideo(file, opts.run)));
    } catch (e) {
      const missing = (e as NodeJS.ErrnoException)?.code === "ENOENT";
      parts.push({
        errors: [],
        warnings: [
          problem(
            "probe_unavailable",
            missing
              ? "ffprobe is not installed, so codecs, frame rate and resolution were not checked."
              : "ffprobe could not read the file, so codecs, frame rate and resolution were not checked.",
          ),
        ],
      });
    }
  }
  return merge(...parts);
}

/** One line per error, for the screen or a PlatformError message. */
export function describeProblems(check: VideoCheck): string {
  return check.errors.map((e) => e.message).join(" ");
}
