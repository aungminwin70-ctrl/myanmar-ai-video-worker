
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
  res.json({
    status: "ok",
    rendering: isRendering
  });
});

// Authenticate before accepting uploaded files.
function authenticate(req, res, next) {
  if (!API_SECRET ||
      req.headers["x-api-secret"] !== API_SECRET) {
    return res.status(401).json({
      status: "error",
      error: "Unauthorized"
    });
  }

  if (!BOT_TOKEN) {
    return res.status(500).json({
      status: "error",
      error: "Telegram token missing"
    });
  }

  next();
}

function assEscape(value) {
  return String(value || "")
    .replace(/\\/g, "\\\\")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/\r?\n/g, "\\N");
}

function getSubtitleColor(color) {
  const colors = {
    white: "&H00FFFFFF",
    yellow: "&H0000FFFF",
    green: "&H0000FF00"
  };

  return colors[color] || colors.white;
}

function getSubtitleSize(size) {
  const sizes = {
    medium: 32,
    large: 42,
    xlarge: 52
  };

  return sizes[size] || sizes.large;
}

function getSubtitleAlignment(position) {
  const positions = {
    top: 8,
    center: 5,
    bottom: 2
  };

  return positions[position] || 2;
}

function createAssFile(filePath, text, settings = {}) {
  const fontSize = getSubtitleSize(settings.size);
  const color = getSubtitleColor(settings.color);
  const alignment = getSubtitleAlignment(settings.position);

  const content = `[Script Info]
Title: Myanmar AI Recap
ScriptType: v4.00+
WrapStyle: 2
ScaledBorderAndShadow: yes
PlayResX: 854
PlayResY: 480

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Noto Sans Myanmar,${fontSize},${color},&H000000FF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,2,1,${alignment},30,30,35,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,9:59:59.00,Default,,0,0,0,,${assEscape(text)}
`;

  fs.writeFileSync(filePath, content, "utf8");
}

app.post(
  "/render",
  authenticate,
  upload.single("video"),
  async (req, res) => {
    let input = req.file?.path;
    let output = null;
    let subtitleFile = null;

    if (!req.file) {
      return res.status(400).json({
        error: "Video file required"
      });
    }

    if (isRendering) {
      try {
        fs.unlinkSync(input);
      } catch {}

      return res.status(429).json({
        error: "Queue busy. Try again later."
      });
    }

    isRendering = true;

    try {
      const chatId = req.body.chat_id;

      if (!chatId) {
        return res.status(400).json({
          error: "chat_id required"
        });
      }

      const aspect =
        req.body.aspect === "16:9" ? "16:9" : "9:16";

      const size = aspect === "16:9"
        ? "854:480"
        : "480:854";

      const id = crypto.randomUUID();

      output = path.join(WORK_DIR, `${id}.mp4`);
      subtitleFile = path.join(WORK_DIR, `${id}.ass`);

      const subtitle = String(req.body.subtitle || "").trim();

      const hasSubtitle = subtitle.length > 0;

      if (hasSubtitle) {
        createAssFile(subtitleFile, subtitle, {
          size: req.body.subtitle_size,
          color: req.body.subtitle_color,
          position: req.body.subtitle_position
        });
      }

      let filters =
        `scale=${size}:force_original_aspect_ratio=increase,crop=${size}`;

      if (hasSubtitle) {
        filters += `,subtitles=${subtitleFile}:fontsdir=/usr/share/fonts/truetype/noto`;
      }

      await new Promise((resolve, reject) => {
        ffmpeg(input)
          .videoFilters(filters)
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

      const outputSize = fs.statSync(output).size;

      if (outputSize > 50 * 1024 * 1024) {
        throw new Error("Output MP4 exceeds 50 MB");
      }

      const form = new FormData();

      form.append("chat_id", String(chatId));
      form.append("supports_streaming", "true");

      form.append("video", fs.createReadStream(output), {
        filename: "myanmar-ai-recap.mp4",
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

      if (!telegram.data.ok) {
        throw new Error("Telegram video sending failed");
      }

      return res.json({
        status: "success",
        message: "MP4 sent to Telegram",
        aspect,
        subtitle: hasSubtitle,
        output_size: outputSize,
        telegram: true
      });

    } catch (error) {
      console.error("Render error:", error.message);

      if (!res.headersSent) {
        return res.status(500).json({
          status: "error",
          message: error.message
        });
      }

    } finally {
      isRendering = false;

      for (const file of [input, output, subtitleFile]) {
        if (file) {
          try {
            fs.unlinkSync(file);
          } catch {}
        }
      }
    }
  }
);

// Upload and rendering errors.
app.use((error, req, res, next) => {
  console.error("Server error:", error.message);

  if (error instanceof multer.MulterError) {
    return res.status(400).json({
      error: error.message
    });
  }

  return res.status(400).json({
    error: error.message || "Request failed"
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Video worker running on port ${PORT}`);
});
