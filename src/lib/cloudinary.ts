import { v2 as cloudinary } from "cloudinary";
import { env } from "../config/env.js";
import { badRequest } from "./http-error.js";

const { cloudName, apiKey, apiSecret } = env.cloudinary;
const configured = Boolean(cloudName && apiKey && apiSecret);

if (configured) {
  cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
}

/** Inline photos travel with every player list, so production only takes small ones. The frontend shrinks photos well below this. */
const MAX_INLINE_BYTES = 300 * 1024;

export async function uploadPlayerImage(file: Express.Multer.File): Promise<string> {
  if (!configured) {
    // Without Cloudinary, store the image inline in the database so sign-up and profile photos still work.
    if (env.isProduction && file.size > MAX_INLINE_BYTES) throw badRequest("This photo is too large. Refresh the page and try again, or use a smaller photo.");
    return `data:${file.mimetype};base64,${file.buffer.toString("base64")}`;
  }

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: "team/players",
        resource_type: "image",
        transformation: [{ width: 400, height: 400, crop: "fill", gravity: "face" }],
      },
      (error, result) => (error || !result ? reject(error ?? new Error("Upload failed")) : resolve(result.secure_url)),
    );
    stream.end(file.buffer);
  });
}
