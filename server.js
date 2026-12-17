
import express from "express";

const app = express();
app.use(express.json({ limit: "2mb" }));

app.get("/", (req, res) => {
  res.json({
    status: "online",
    service: "Myanmar AI Video Worker"
  });
});

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

app.post("/render", async (req, res) => {
  res.status(501).json({
    status: "not_ready",
    message: "Video renderer is being configured"
  });
});

const PORT = process.env.PORT || 10000;

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Video worker running on ${PORT}`);
});

