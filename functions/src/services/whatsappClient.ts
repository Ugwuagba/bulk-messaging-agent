import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  AuthenticationState,
  SignalDataTypeMap,
  initAuthCreds,
  useMultiFileAuthState,
  BufferJSON,
  proto,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import qrcodeTerminal from "qrcode-terminal";
import QRCode from "qrcode";
import fs from "fs";
import path from "path";
import os from "os";
import { db } from "../config/firebase";

const SESSION_COLLECTION = "whatsapp_sessions";
const SESSION_DOC_ID = "default_session";

/**
 * Custom Firestore Authentication State Storage Adapter for Baileys.
 * Persists auth credentials and signal keys into Firestore to maintain
 * login sessions across serverless Cloud Functions restarts.
 */
async function useFirestoreAuthState(): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
}> {
  const docRef = db.collection(SESSION_COLLECTION).doc(SESSION_DOC_ID);
  const keysRef = docRef.collection("keys");

  // Fetch or initialize creds
  const docSnap = await docRef.get();
  let creds = docSnap.exists
    ? JSON.parse(docSnap.data()?.creds, BufferJSON.reviver)
    : initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data: { [id: string]: any } = {};
          await Promise.all(
            ids.map(async (id) => {
              const keySnap = await keysRef.doc(`${type}-${id}`).get();
              if (keySnap.exists) {
                const value = JSON.parse(keySnap.data()?.value, BufferJSON.reviver);
                data[id] = value;
              }
            })
          );
          return data;
        },
        set: async (data) => {
          const batch = db.batch();
          for (const category in data) {
            const categoryData = data[category as keyof SignalDataTypeMap];
            if (categoryData) {
              for (const id in categoryData) {
                const value = categoryData[id];
                const keyDoc = keysRef.doc(`${category}-${id}`);
                if (value) {
                  batch.set(keyDoc, {
                    value: JSON.stringify(value, BufferJSON.replacer),
                    updatedAt: new Date().toISOString(),
                  });
                } else {
                  batch.delete(keyDoc);
                }
              }
            }
          }
          await batch.commit();
        },
      },
    },
    saveCreds: async () => {
      await docRef.set(
        {
          creds: JSON.stringify(creds, BufferJSON.replacer),
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
    },
  };
}

let activeSocket: ReturnType<typeof makeWASocket> | null = null;

/**
 * Initializes or returns the active Baileys WhatsApp client socket.
 */
export async function getWhatsAppClient() {
  if (activeSocket) {
    return activeSocket;
  }

  let authState: { state: AuthenticationState; saveCreds: () => Promise<void> };

  try {
    authState = await useFirestoreAuthState();
  } catch (err: any) {
    console.warn(
      "Firestore Auth State unavailable (missing GCP project credentials). Using local file session ('./whatsapp_session')."
    );
    authState = await useMultiFileAuthState("./whatsapp_session");
  }

  const { state, saveCreds } = authState;
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false, // Handled manually below for custom terminal formatting
    browser: ["Firebase Automation Agent", "Chrome", "1.0.0"],
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log("\n=======================================================");
      console.log("SCAN THE QR CODE BELOW TO AUTHENTICATE WHATSAPP AGENT:");
      console.log("=======================================================\n");
      qrcodeTerminal.generate(qr, { small: true });
      console.log("\n=======================================================\n");

      try {
        const artifactsDir = "C:\\Users\\OMEN\\.gemini\\antigravity-ide\\brain\\1f7caf4c-df8d-4880-a7f0-d444d385d81c";
        const tempDir = fs.existsSync(artifactsDir) ? path.resolve(__dirname, "../../../") : os.tmpdir();
        const pngPath = path.join(tempDir, "qr.png");
        const htmlPath = path.join(tempDir, "qr.html");

        // Generate crisp, high-resolution PNG image
        await QRCode.toFile(pngPath, qr, { scale: 10, margin: 4 });

        if (fs.existsSync(artifactsDir)) {
          const artifactPngPath = path.join(artifactsDir, "qr.png");
          fs.copyFileSync(pngPath, artifactPngPath);
        }

        // Generate HTML preview file
        const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>WhatsApp Agent Authentication QR Code</title>
  <style>
    body {
      background: #111b21;
      color: #e9edef;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      margin: 0;
    }
    .card {
      background: #202c33;
      padding: 30px;
      border-radius: 16px;
      box-shadow: 0 10px 30px rgba(0,0,0,0.5);
      text-align: center;
      max-width: 400px;
    }
    h2 { color: #00a884; margin-top: 0; }
    img { width: 320px; height: 320px; border-radius: 12px; background: white; padding: 10px; }
    p { color: #8696a0; font-size: 14px; margin-top: 15px; }
  </style>
</head>
<body>
  <div class="card">
    <h2>Scan WhatsApp QR Code</h2>
    <img src="qr.png" alt="WhatsApp QR Code" />
    <p>Open WhatsApp on your phone → Settings → Linked Devices → Link a Device</p>
  </div>
</body>
</html>`;
        fs.writeFileSync(htmlPath, htmlContent);
        console.log(`High-res QR Code generated at: ${pngPath} and ${htmlPath}`);
      } catch (e) {
        console.error("Failed to write QR image file:", e);
      }
    }

    if (connection === "close") {
      const shouldReconnect =
        (lastDisconnect?.error as Boom)?.output?.statusCode !==
        DisconnectReason.loggedOut;
      console.log(
        "WhatsApp connection closed due to error:",
        lastDisconnect?.error,
        ", reconnecting:",
        shouldReconnect
      );

      activeSocket = null;
      if (shouldReconnect) {
        getWhatsAppClient();
      }
    } else if (connection === "open") {
      console.log("WhatsApp Gateway Client connected successfully!");
    }
  });

  activeSocket = sock;
  return sock;
}

/**
 * Helper utility to delay execution with randomized jitter.
 * @param ms Delay in milliseconds
 */
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Bulk Distribution Engine & Safety Controls
 * Sends message to multiple WhatsApp recipients sequentially with rate-limiting.
 *
 * @param recipients Array of sanitized WhatsApp JIDs (e.g. ['2348012345678@s.whatsapp.net'])
 * @param message Message text to send
 */
export async function sendBulkMessages(
  recipients: string[],
  message: string
): Promise<{
  total: number;
  successful: number;
  failed: number;
  details: Array<{ jid: string; status: "success" | "failed"; error?: string }>;
}> {
  const sock = await getWhatsAppClient();
  const results: Array<{ jid: string; status: "success" | "failed"; error?: string }> = [];
  let successful = 0;
  let failed = 0;

  console.log(`Starting bulk distribution engine for ${recipients.length} recipients.`);

  for (let i = 0; i < recipients.length; i++) {
    const jid = recipients[i];

    try {
      // Validate recipient presence on WhatsApp (optional safeguard check)
      const onWhatsAppList = await sock.onWhatsApp(jid.split("@")[0]);
      const onWhatsApp = onWhatsAppList?.[0];
      if (!onWhatsApp?.exists) {
        console.warn(`Recipient ${jid} is not registered on WhatsApp. Skipping.`);
        failed++;
        results.push({
          jid,
          status: "failed",
          error: "Number not registered on WhatsApp",
        });
      } else {
        // Send message
        await sock.sendMessage(onWhatsApp.jid, { text: message });
        console.log(`[${i + 1}/${recipients.length}] Sent message to ${onWhatsApp.jid}`);
        successful++;
        results.push({ jid: onWhatsApp.jid, status: "success" });
      }
    } catch (err: any) {
      console.error(`[${i + 1}/${recipients.length}] Failed to send to ${jid}:`, err?.message || err);
      failed++;
      results.push({
        jid,
        status: "failed",
        error: err?.message || String(err),
      });
    }

    // Apply mandatory rate-limiting delay between 3 to 7 seconds for anti-spam safety
    if (i < recipients.length - 1) {
      const randomDelay = Math.floor(Math.random() * (7000 - 3000 + 1)) + 3000;
      console.log(`Rate-limiting pause: waiting ${(randomDelay / 1000).toFixed(1)}s...`);
      await delay(randomDelay);
    }
  }

  console.log(
    `Bulk distribution completed. Success: ${successful}, Failed: ${failed}, Total: ${recipients.length}`
  );

  return {
    total: recipients.length,
    successful,
    failed,
    details: results,
  };
}

/**
 * Sends a single WhatsApp message immediately.
 */
export async function sendSingleMessage(jid: string, message: string): Promise<boolean> {
  try {
    const sock = await getWhatsAppClient();
    const cleanNumber = jid.split("@")[0];
    const onWhatsAppList = await sock.onWhatsApp(cleanNumber);
    const onWhatsApp = onWhatsAppList?.[0];

    const targetJid = onWhatsApp?.exists ? onWhatsApp.jid : jid;
    await sock.sendMessage(targetJid, { text: message });
    console.log(`Single WhatsApp message delivered to ${targetJid}`);
    return true;
  } catch (error) {
    console.error(`Failed to send single WhatsApp message to ${jid}:`, error);
    return false;
  }
}
