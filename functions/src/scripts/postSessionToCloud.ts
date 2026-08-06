import fs from "fs";
import path from "path";
import http from "http";
import https from "https";

async function postSessionToCloud() {
  const sessionDir = path.resolve(__dirname, "../../whatsapp_session");
  if (!fs.existsSync(sessionDir)) {
    console.error("Local session directory not found.");
    return;
  }

  const files = fs.readdirSync(sessionDir);
  let credsObj = null;
  const keysObj: Record<string, any> = {};

  for (const file of files) {
    const content = fs.readFileSync(path.join(sessionDir, file), "utf-8");
    if (file === "creds.json") {
      credsObj = JSON.parse(content);
    } else {
      const keyId = file.replace(".json", "");
      keysObj[keyId] = JSON.parse(content);
    }
  }

  const payload = JSON.stringify({
    creds: credsObj,
    keys: keysObj,
  });

  console.log(`Posting ${files.length} session keys to Cloud Function endpoint...`);

  const url = new URL("https://uploadsessioncredentials-ujzj6cw2xa-uc.a.run.app");
  const options = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload),
    },
  };

  const req = https.request(url, options, (res) => {
    let body = "";
    res.on("data", (chunk) => (body += chunk));
    res.on("end", () => {
      console.log("Cloud Function Response:", body);
      process.exit(0);
    });
  });

  req.on("error", (e) => {
    console.error("Failed to post session to Cloud Function:", e);
    process.exit(1);
  });

  req.write(payload);
  req.end();
}

postSessionToCloud();
