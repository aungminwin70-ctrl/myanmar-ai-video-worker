
import express from "express";
import multer from "multer";
import ffmpeg from "fluent-ffmpeg";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import FormData from "form-data";
import axios from "axios";

const app = express();
app.use(express.json({ limit: "2mb" }));

const PORT = process.env.PORT || 10000;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const API_SECRET = process.env.RENDER_API_SECRET;

const WORK_DIR = path.join(os.tmpdir(), "myanmar-ai-video");
fs.mkdirSync(WORK_DIR, { recursive: true });

let isRendering = false;

const upload = multer({
  dest: WORK_DIR,
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype?.startsWith("video/")) {
      cb(null, true);
    } else {
      cb(new Error("Video files only"));
    }
  }
});

app.get("/", (req, res) => {
  res.json({
    status: "online",
    service: "Myanmar AI Video Worker"
  });
});

app.get("/health", (req, res) => {
  res.json({ status: "ok", rendering: isRendering });
});

app.post("/render", upload.single("video"), async (req, res) => {
  let input = req.file?.path;
  let output = null;

  try {
    if (!API_SECRET || req.headers["x-api-secret"] !== API_SECRET) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    if (!BOT_TOKEN) {
      return res.status(500).json({ error: "Telegram token missing" });
    }

    if (!req.file) {
      return res.status(400).json({ error: "Video file required" });
    }

    const chatId = req.body.chat_id;
    if (!chatId) {
      return res.status(400).json({ error: "chat_id required" });
    }

    if (isRendering) {
      return res.status(429).json({ error: "Queue busy. Try again later." });
    }

    const aspect = req.body.aspect === "16:9" ? "16:9" : "9:16";
    isRendering = true;

    const id = crypto.randomUUID();
    output = path.join(WORK_DIR, `${id}.mp4`);

    // Low-resolution settings for 512 MB RAM.
    const size = aspect === "16:9"
      ? "854:480"
      : "480:854";

    await new Promise((resolve, reject) => {
      ffmpeg(input)
        .videoFilters(
          `scale=${size}:force_original_aspect_ratio=increase,crop=${size}`
        )
        .videoCodec("libx264")
        .audioCodec("aac")
        .outputOptions([
          "-preset ultrafast",
          "-crf 30",
          "-threads 1",
          "-pix_fmt yuv420p",
          "-movflags +faststart",
          "-max_muxing_queue_size 256"
        ])
        .format("mp4")
        .on("end", resolve)
        .on("error", reject)
        .save(output);
    });

    const form = new FormData();
    form.append("chat_id", chatId);
    form.append("supports_streaming", "true");
    form.append("video", fs.createReadStream(output), {
      filename: "recap.mp4",
      contentType: "video/mp4"
    });

    const telegram = await axios.post(
      `https://api.telegram.org/bot${BOT_TOKEN}/sendVideo`,
      form,
      {
        headers: form.getHeaders(),
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        timeout: 120000
      }
    );

    res.json({
      status: "success",
      message: "MP4 sent to Telegram",
      telegram: telegram.data.ok
    });

  } catch (error) {
    console.error("Render error:", error.message);

    if (!res.headersSent) {
      res.status(500).json({
        status: "error",
        message: error.message
      });
    }
  } finally {
    isRendering = false;
    for (const file of [input, output]) {
      if (file) {
        try {
          fs.unlinkSync(file);
        } catch {}
      }
    }
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Video worker running on port ${PORT}`);
});
