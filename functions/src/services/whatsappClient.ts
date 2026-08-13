import makeWASocket, {
  Browsers,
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
import { sanitizeToJid } from "../utils/phoneSanitizer";

const SESSION_COLLECTION = "whatsapp_sessions";
const SESSION_DOC_ID = "default_session";

/**
 * Custom Firestore Authentication State Storage Adapter for Baileys.
 */
/**
 * Custom Firestore Authentication State Storage Adapter for Baileys.
 */
async function useFirestoreAuthState(forceNew = false): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
}> {
  const docRef = db.collection(SESSION_COLLECTION).doc(SESSION_DOC_ID);
  const keysRef = docRef.collection("keys");

  let creds;

  if (forceNew) {
    creds = initAuthCreds();
  } else {
    // Fetch or initialize creds
    const docSnap = await docRef.get();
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
let connectionPromise: Promise<ReturnType<typeof makeWASocket>> | null = null;
let isSocketConnected = false;

/**
 * Initializes or returns the active Baileys WhatsApp client socket,
 * waiting until connection === "open" before resolving.
 */
export async function getWhatsAppClient(forceRefresh = false): Promise<ReturnType<typeof makeWASocket>> {
  if (activeSocket && isSocketConnected && !forceRefresh) {
    return activeSocket;
  }
  if (connectionPromise && !forceRefresh) {
    return connectionPromise;
  }
  if (forceRefresh && activeSocket) {
    try {
      activeSocket.end(undefined);
    } catch (e) {}
    activeSocket = null;
    connectionPromise = null;
    isSocketConnected = false;
  }

  connectionPromise = new Promise(async (resolve, reject) => {
    let authState: { state: AuthenticationState; saveCreds: () => Promise<void> };

    try {
      authState = await useFirestoreAuthState(forceRefresh);
    } catch (err: any) {
      console.warn("Firestore Auth State unavailable. Using local file session ('./whatsapp_session').");
      authState = await useMultiFileAuthState("./whatsapp_session");
    }

    const { state, saveCreds } = authState;
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      browser: Browsers.ubuntu("Chrome"),
      markOnlineOnConnect: false,
    });

    sock.ev.on("creds.update", saveCreds);

    const connectionTimeout = setTimeout(() => {
      if (!isSocketConnected) {
        console.warn("WhatsApp connection handshake timed out after 15s. Socket is NOT connected.");
        activeSocket = sock;
        resolve(sock);
      }
    }, 15000);

    sock.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        console.log("\n=======================================================");
        console.log("SCAN THE QR CODE BELOW TO AUTHENTICATE WHATSAPP AGENT:");
        console.log("=======================================================\n");
        qrcodeTerminal.generate(qr, { small: true });
        console.log("\n=======================================================\n");

        try {
          const dataUrl = await QRCode.toDataURL(qr, { scale: 10, margin: 4 });
          await db.collection(SESSION_COLLECTION).doc(SESSION_DOC_ID).set(
            { qrCodeDataUrl: dataUrl, isAuthenticated: false, updatedAt: new Date().toISOString() },
            { merge: true }
          );

          const artifactsDir = "C:\\Users\\OMEN\\.gemini\\antigravity-ide\\brain\\1f7caf4c-df8d-4880-a7f0-d444d385d81c";
          const tempDir = fs.existsSync(artifactsDir) ? path.resolve(__dirname, "../../../") : os.tmpdir();
          const pngPath = path.join(tempDir, "qr.png");
          await QRCode.toFile(pngPath, qr, { scale: 10, margin: 4 });
        } catch (e) {
          console.error("Failed to write QR image file:", e);
        }
      }

      if (connection === "open") {
        console.log("WhatsApp Gateway Client connected successfully and OPEN!");
        clearTimeout(connectionTimeout);
        activeSocket = sock;
        isSocketConnected = true;
        // Remove QR code Data URL once authenticated
        await db.collection(SESSION_COLLECTION).doc(SESSION_DOC_ID).set(
          { qrCodeDataUrl: null, isAuthenticated: true, updatedAt: new Date().toISOString() },
          { merge: true }
        );
        resolve(sock);
      } else if (connection === "close") {
        isSocketConnected = false;
        const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
        console.log(`WhatsApp connection closed with status code: ${statusCode}`);
        if (statusCode === DisconnectReason.loggedOut) {
          console.warn("WhatsApp session logged out. Wiping credentials from Firestore.");
          await clearWhatsAppSession();
        }
        activeSocket = null;
        connectionPromise = null;
      }
    });
  });

  return connectionPromise;
}

/**
 * Clears stored session data from Firestore and resets active socket connection
 */
export async function clearWhatsAppSession(): Promise<void> {
  if (activeSocket) {
    try {
      activeSocket.end(undefined);
    } catch (e) {}
    activeSocket = null;
  }
  connectionPromise = null;
  isSocketConnected = false;

  const docRef = db.collection(SESSION_COLLECTION).doc(SESSION_DOC_ID);
  const keysSnap = await docRef.collection("keys").get();
  const batch = db.batch();
  keysSnap.forEach((doc) => batch.delete(doc.ref));
  batch.delete(docRef);
  await batch.commit();
  console.log("Firestore whatsapp_sessions and keys wiped successfully.");
}

/**
 * Generates an 8-character WhatsApp Pairing Code for linking via phone number.
 */
export async function requestWhatsAppPairingCode(rawPhoneNumber: string): Promise<string> {
  // 1. Clear stale session data
  await clearWhatsAppSession();

  // 2. Format phone number to clean digits (e.g. 2348052926468)
  const sanitized = sanitizeToJid(rawPhoneNumber);
  const digitsOnly = sanitized.jid.split("@")[0];

  console.log(`Requesting WhatsApp pairing code for phone number: ${digitsOnly}...`);

  // 3. Initialize fresh auth state & socket
  const authState = await useFirestoreAuthState(true);
  const { state, saveCreds } = authState;
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    browser: Browsers.ubuntu("Chrome"),
    markOnlineOnConnect: false,
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect } = update;
    if (connection === "open") {
      console.log("WhatsApp Pairing Code Session Connected & Open!");
      activeSocket = sock;
      isSocketConnected = true;
      await db.collection(SESSION_COLLECTION).doc(SESSION_DOC_ID).set(
        { qrCodeDataUrl: null, pairingCode: null, isAuthenticated: true, updatedAt: new Date().toISOString() },
        { merge: true }
      );
    } else if (connection === "close") {
      isSocketConnected = false;
      const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
      if (statusCode === DisconnectReason.loggedOut) {
        await clearWhatsAppSession();
      }
    }
  });

  // Wait 3 seconds for WebSocket connection initialization before requesting code
  await new Promise((resolve) => setTimeout(resolve, 3000));

  const rawCode = await sock.requestPairingCode(digitsOnly);
  const pairingCode = rawCode?.match(/.{1,4}/g)?.join("-") || rawCode;
  console.log(`Successfully generated pairing code: ${pairingCode} for ${digitsOnly}`);

  activeSocket = sock;

  // Store pairing code in Firestore for UI display
  await db.collection(SESSION_COLLECTION).doc(SESSION_DOC_ID).set(
    { pairingCode, phoneUsed: digitsOnly, isAuthenticated: false, updatedAt: new Date().toISOString() },
    { merge: true }
  );

  return pairingCode;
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
  console.log(`Starting bulk distribution engine for ${recipients.length} recipients.`);
  
  let sock = await getWhatsAppClient();
  const results: Array<{ jid: string; status: "success" | "failed"; error?: string }> = [];
  let successful = 0;
  let failed = 0;

  for (let i = 0; i < recipients.length; i++) {
    const item = recipients[i];
    const jid = typeof item === "string" ? item : item.jid;
    const docId = typeof item === "string" ? undefined : item.docId;

    let sendSuccess = false;
    let attempts = 0;
    const maxAttempts = 3;

    while (!sendSuccess && attempts < maxAttempts) {
      attempts++;
      try {
        sock = await getWhatsAppClient();
        const onWhatsAppList = await sock.onWhatsApp(jid.split("@")[0]);
        const onWhatsApp = onWhatsAppList?.[0];
        const targetJid = onWhatsApp?.exists ? onWhatsApp.jid : jid;

        await sock.sendMessage(targetJid, { text: message });
        console.log(`[${i + 1}/${recipients.length}] Sent message to ${targetJid}`);
        successful++;
        sendSuccess = true;
        results.push({ jid: targetJid, status: "success" });

        if (docId && onMessageSuccess) {
          try {
            await onMessageSuccess(docId, targetJid);
          } catch (e) {
            console.warn(`Failed to execute onMessageSuccess callback for docId ${docId}:`, e);
          }
        }
      } catch (err: any) {
        console.error(`[${i + 1}/${recipients.length}] Attempt ${attempts} failed for ${jid}:`, err?.message || err);
        if (attempts < maxAttempts) {
          console.log(`Reconnecting WhatsApp gateway client (attempt ${attempts + 1}/${maxAttempts})...`);
          await delay(2500);
          try {
            sock = await getWhatsAppClient(true);
          } catch (e) {}
        } else {
          failed++;
          results.push({
            jid,
            status: "failed",
            error: err?.message || String(err),
          });
        }
      }
    }

    // Apply anti-spam rate limiting pause (6.5s to 8.5s - average 7.0 seconds)
    if (i < recipients.length - 1) {
      const randomDelay = Math.floor(Math.random() * (8500 - 6500 + 1)) + 6500;
      console.log(`Pacing next message by ${(randomDelay / 1000).toFixed(1)}s for WhatsApp anti-spam compliance...`);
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
