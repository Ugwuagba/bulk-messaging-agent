import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  AuthenticationState,
  SignalDataTypeMap,
  initAuthCreds,
  useMultiFileAuthState,
  BufferJSON,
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
  let creds;

  if (!docSnap.exists || !docSnap.data()?.creds) {
    creds = initAuthCreds();
  } else {
    const rawCreds = docSnap.data()?.creds;
    if (typeof rawCreds === "object") {
      creds = rawCreds;
    } else {
      try {
        creds = JSON.parse(rawCreds, BufferJSON.reviver);
      } catch (e) {
        try {
          creds = JSON.parse(rawCreds);
        } catch (e2) {
          creds = initAuthCreds();
        }
      }
    }
  }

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
                const rawVal = keySnap.data()?.value;
                let value;
                if (typeof rawVal === "object") {
                  value = rawVal;
                } else {
                  try {
                    value = JSON.parse(rawVal, BufferJSON.reviver);
                  } catch (e) {
                    try {
                      value = JSON.parse(rawVal);
                    } catch (e2) {
                      value = rawVal;
                    }
                  }
                }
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
      "Firestore Auth State unavailable. Using local file session ('./whatsapp_session')."
    );
    authState = await useMultiFileAuthState("./whatsapp_session");
  }

  const { state, saveCreds } = authState;
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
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

        await QRCode.toFile(pngPath, qr, { scale: 10, margin: 4 });

        if (fs.existsSync(artifactsDir)) {
          const artifactPngPath = path.join(artifactsDir, "qr.png");
          fs.copyFileSync(pngPath, artifactPngPath);
        }

        const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>WhatsApp Agent Authentication QR Code</title>
</head>
<body style="background:#111b21;color:#fff;text-align:center;padding:50px;">
  <h2>Scan WhatsApp QR Code</h2>
  <img src="qr.png" style="width:300px;border-radius:12px;background:white;padding:10px;" />
</body>
</html>`;
        fs.writeFileSync(htmlPath, htmlContent);
      } catch (e) {
        console.error("Failed to write QR image file:", e);
      }
    }

    if (connection === "close") {
      const shouldReconnect =
        (lastDisconnect?.error as Boom)?.output?.statusCode !==
        DisconnectReason.loggedOut;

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

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface BulkRecipientItem {
  jid: string;
  docId?: string;
}

/**
 * Bulk Distribution Engine & Safety Controls
 */
export async function sendBulkMessages(
  recipients: Array<string | BulkRecipientItem>,
  message: string,
  onMessageSuccess?: (docId: string, jid: string) => Promise<void>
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
    const item = recipients[i];
    const jid = typeof item === "string" ? item : item.jid;
    const docId = typeof item === "string" ? undefined : item.docId;

    try {
      const onWhatsAppList = await sock.onWhatsApp(jid.split("@")[0]);
      const onWhatsApp = onWhatsAppList?.[0];
      const targetJid = onWhatsApp?.exists ? onWhatsApp.jid : jid;

      await sock.sendMessage(targetJid, { text: message });
      console.log(`[${i + 1}/${recipients.length}] Sent message to ${targetJid}`);
      successful++;
      results.push({ jid: targetJid, status: "success" });

      if (docId && onMessageSuccess) {
        try {
          await onMessageSuccess(docId, targetJid);
        } catch (e) {
          console.warn(`Failed to execute onMessageSuccess callback for docId ${docId}:`, e);
        }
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

    // Apply anti-spam rate limiting pause (1.0s to 2.5s)
    if (i < recipients.length - 1) {
      const randomDelay = Math.floor(Math.random() * (2500 - 1000 + 1)) + 1000;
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
