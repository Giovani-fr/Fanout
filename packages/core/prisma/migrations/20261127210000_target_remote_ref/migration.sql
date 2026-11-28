-- Instagram: the media container of a target, so a retry resumes instead of uploading again.
ALTER TABLE "PostTarget" ADD COLUMN     "remoteRef" TEXT;
