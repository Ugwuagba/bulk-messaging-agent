import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onRequest } from "firebase-functions/v2/https";
import { setGlobalOptions } from "firebase-functions/v2";
import { db } from "./config/firebase";
import { sanitizeToJid } from "./utils/phoneSanitizer";
import { sendSingleMessage, sendBulkMessages, clearWhatsAppSession, getWhatsAppClient, requestWhatsAppPairingCode } from "./services/whatsappClient";

// Global Cloud Functions Configuration
setGlobalOptions({
  region: "us-central1",
  maxInstances: 10,
  timeoutSeconds: 540, // 9 minutes timeout for bulk operations
  memory: "512MiB",
});

// ============================================================================
// 💬 DEFAULT MESSAGE TEMPLATES (YALCON 2026 Customizations)
// ============================================================================

// 1. WhatsApp Group Invite Link:
export const DEFAULT_WHATSAPP_GROUP_LINK = "https://chat.whatsapp.com/LOJQw2ovvrm7mdH1h4HzdN";

// 2. Welcome Onboarding Message:
export const DEFAULT_WELCOME_MESSAGE = 
  `Hello {{name}}! 👋\n\n` +
  `Welcome to YALCON 2026! We are thrilled to have you join the next generation of African leaders.\n\n` +
  `You can find all the event details, speaker lineups, and schedules on our official website:\n` +
  `🌐 https://yalcon-2026.vercel.app/\n\n` +
  `Also, be sure to join our official WhatsApp Group for real-time updates and to connect with other delegates:\n` +
  `👉 ${DEFAULT_WHATSAPP_GROUP_LINK}\n\n` +
  `Best regards,\nThe YALCON 2026 Team`;

// 3. Scheduled Broadcast Message:
export const DEFAULT_BROADCAST_MESSAGE = 
  `🌟 *Weekly Update: Young African Leaders Conference 2026!* 🌟\n\n` +
  `Hope you're having a great week! As we get closer to the summit, we want to make sure you have everything you need.\n\n` +
  `Check out the latest updates and finalized schedules on our website:\n` +
  `🌐 https://yalcon-2026.vercel.app/\n\n` +
  `If you haven't already, join the conversation in our delegate WhatsApp Group:\n` +
  `👉 ${DEFAULT_WHATSAPP_GROUP_LINK}\n\n` +
  `Have a wonderful day ahead!\n— The YALCON 2026 Team`;

/**
 * Helper to extract WhatsApp / Phone numbers from delegate documents:
 * Primary: `whatsApp`, Fallback: `phone`
 */
function extractDelegatePhone(data: any): string | undefined {
  if (!data) return undefined;
  return data.whatsApp || data.phone || data.whatsapp || data.phoneNumber;
}

/**
 * Helper to construct recipient name from delegate fields:
 * Format: `firstName` + `lastName`, Fallback: `fullName`, `lastName`, or `"Delegate"`
 */
function extractDelegateName(data: any): string {
  if (!data) return "Delegate";
  if (data.firstName) {
    return `${data.firstName} ${data.lastName || ""}`.trim();
  }
  return data.fullName || data.lastName || data.name || "Delegate";
}

/**
 * Helper to fetch dynamic message template from Firestore `settings/whatsapp_templates` document.
 * Falls back to default hardcoded strings if not set in Firestore.
 */
async function getMessageTemplate(
  templateType: "welcome" | "broadcast",
  fallbackTemplate: string,
  variables: Record<string, string> = {}
): Promise<string> {
  let templateText = fallbackTemplate;
  let groupLink = DEFAULT_WHATSAPP_GROUP_LINK;

  try {
    const docSnap = await db.collection("settings").doc("whatsapp_templates").get();
    if (docSnap.exists) {
      const data = docSnap.data();
      if (data?.[templateType]?.message) {
        templateText = data[templateType].message;
      }
      if (data?.groupLink || data?.[templateType]?.groupLink) {
        groupLink = data?.groupLink || data[templateType].groupLink;
      }
    }
  } catch (err) {
    console.warn("Could not read message template from Firestore settings. Using default fallback.");
  }

  // Replace placeholders like {{name}} and {{groupLink}}
  let finalMessage = templateText
    .replace(/{{name}}/g, variables.name || "Delegate")
    .replace(/{{groupLink}}/g, groupLink);

  return finalMessage;
}

/**
 * Reusable Core Broadcast Runner for `delegates` collection
 */
async function executeBulkBroadcast(broadcastTag: string, force = false) {
  console.log(`[${broadcastTag}] Starting WhatsApp broadcast execution for delegates...`);

  // Mutex Lock Check to prevent concurrent broadcast runs
  const runLockRef = db.collection("broadcast_state").doc("current_run");
  if (!force) {
    const lockSnap = await runLockRef.get();
    if (lockSnap.exists) {
      const lockData = lockSnap.data();
      if (lockData?.isRunning) {
        const startTime = new Date(lockData.startTime).getTime();
        const now = Date.now();
        // If run started less than 3 minutes ago, skip concurrent execution
        if (now - startTime < 3 * 60 * 1000) {
          console.warn(`[${broadcastTag}] A broadcast run is already active (started ${Math.round((now - startTime)/1000)}s ago). Skipping concurrent execution.`);
          return { status: "already_running" };
        }
      }
    }
  }

  await runLockRef.set({ isRunning: true, startTime: new Date().toISOString(), tag: broadcastTag });

  try {
    // 1. Query 'delegates' collection in Firestore
    const delegatesSnap = await db.collection("delegates").get();

    if (delegatesSnap.empty) {
      console.warn(`[${broadcastTag}] No documents found in Firestore 'delegates' collection. Aborting broadcast.`);
      return { status: "empty", total: 0 };
    }

    const pendingRecipients: Array<{ jid: string; docId: string }> = [];
    const userMap = new Map<string, string>(); // JID -> Delegate Name

    delegatesSnap.forEach((doc) => {
      const data = doc.data();

      // SKIP delegates who have already received the broadcast
      if (data.whatsappWelcomeSent === true || data.broadcastSent === true) {
        return;
      }

      const rawPhone = extractDelegatePhone(data);
      const delegateName = extractDelegateName(data);

      if (!rawPhone) {
        console.warn(`Delegate document ${doc.id} is missing both 'whatsApp' and 'phone' fields. Skipping.`);
        return;
      }

      // Sanitize phone number to E.164 format and WhatsApp JID
      const sanitized = sanitizeToJid(rawPhone);

      if (!sanitized.isValid) {
        console.warn(`Delegate document ${doc.id} has invalid phone format ("${rawPhone}"). Skipping.`);
        return;
      }

      if (!userMap.has(sanitized.jid)) {
        pendingRecipients.push({ jid: sanitized.jid, docId: doc.id });
        userMap.set(sanitized.jid, delegateName);
      }
    });

    if (pendingRecipients.length === 0) {
      console.log(`[${broadcastTag}] All delegates have already received the broadcast message! 0 pending remaining.`);
      return { status: "all_delivered", total: 0, pendingRemaining: 0 };
    }

    const BATCH_SIZE = 6;
    const batchToProcess = pendingRecipients.slice(0, BATCH_SIZE);
    const remainingAfterBatch = pendingRecipients.length - batchToProcess.length;

    console.log(`[${broadcastTag}] Found ${pendingRecipients.length} pending delegates. Processing batch of ${batchToProcess.length} (${remainingAfterBatch} remaining).`);

    const broadcastMessage = await getMessageTemplate(
      "broadcast",
      DEFAULT_BROADCAST_MESSAGE
    );

    // Execute bulk message queue for this batch
    const stats = await sendBulkMessages(
      batchToProcess,
      broadcastMessage,
      async (docId: string, jid: string) => {
        await db.collection("delegates").doc(docId).set(
          {
            whatsappWelcomeSent: true,
            broadcastSent: true,
            whatsappWelcomeTimestamp: new Date().toISOString(),
            sanitizedPhone: jid.split("@")[0],
          },
          { merge: true }
        );
      }
    );

    // Log broadcast audit trail into Firestore `broadcast_logs` collection
    await db.collection("broadcast_logs").add({
      tag: broadcastTag,
      timestamp: new Date().toISOString(),
      batchSize: batchToProcess.length,
      successfulCount: stats.successful,
      failedCount: stats.failed,
      pendingRemaining: remainingAfterBatch,
      details: stats.details,
    });

    console.log(`[${broadcastTag}] Batch completed. ${stats.successful} sent, ${remainingAfterBatch} pending remaining.`);

    // If there are still pending delegates remaining, automatically trigger the next batch asynchronously!
    if (remainingAfterBatch > 0) {
      console.log(`[${broadcastTag}] Auto-chaining next batch trigger for ${remainingAfterBatch} remaining delegates...`);
      fetch("https://triggerbroadcastnow-ujzj6cw2xa-uc.a.run.app").catch((e) =>
        console.warn("Failed to auto-chain triggerBroadcastNow:", e)
      );
    }

    return { status: "completed_batch", remainingAfterBatch, ...stats };
  } finally {
    await runLockRef.set({ isRunning: false, endTime: new Date().toISOString() });
  }
}

/**
 * 1. Instant Event-Driven Trigger:
 * Triggered automatically when a new document is created in `delegates/{userId}` collection.
 * Sends an immediate welcome WhatsApp message to the newly registered delegate.
 */
export const sendWelcomeWhatsApp = onDocumentCreated(
  "delegates/{userId}",
  async (event) => {
    const snap = event.data;
    if (!snap) {
      console.log("No document snapshot found in event data.");
      return;
    }

    const userData = snap.data();
    const userId = event.params.userId;
    const rawPhone = extractDelegatePhone(userData);
    const delegateName = extractDelegateName(userData);

    console.log(`Processing new delegate creation trigger for userId: ${userId}`);

    if (!rawPhone) {
      console.warn(`Delegate ${userId} has missing 'whatsApp' and 'phone' fields. Skipping welcome WhatsApp.`);
      return;
    }

    // Sanitize phone number to E.164 format and WhatsApp JID
    const sanitized = sanitizeToJid(rawPhone);

    if (!sanitized.isValid) {
      console.warn(
        `Failed to sanitize phone for delegate ${userId}. Raw: "${rawPhone}", Error: ${sanitized.error}`
      );
      return;
    }

    const welcomeMessage = await getMessageTemplate(
      "welcome",
      DEFAULT_WELCOME_MESSAGE,
      { name: delegateName }
    );

    console.log(`Sending welcome WhatsApp message to ${sanitized.e164} (${sanitized.jid})...`);
    const success = await sendSingleMessage(sanitized.jid, welcomeMessage);

    if (success) {
      // Store delivery status in Firestore delegate document
      await snap.ref.set(
        {
          whatsappWelcomeSent: true,
          whatsappWelcomeTimestamp: new Date().toISOString(),
          sanitizedPhone: sanitized.e164,
        },
        { merge: true }
      );
    }
  }
);

/**
 * 2. Scheduled Cron-Based Broadcast Trigger:
 * Runs at 9:00 AM every Monday and Saturday (`0 9 * * 1,6`) in `Africa/Lagos` time zone.
 * Queries registered WhatsApp numbers from Firestore `delegates` collection and broadcasts a message.
 */
export const scheduledWeeklyBroadcast = onSchedule(
  {
    schedule: "0 9 * * 1,6",
    timeZone: "Africa/Lagos",
    retryCount: 3,
  },
  async () => {
    console.log("Triggering scheduled WhatsApp weekly broadcast for delegates (Monday & Saturday 9:00 AM Africa/Lagos)...");
    await executeBulkBroadcast("weekly_scheduled");
  }
);

/**
 * 3. Manual On-Demand HTTP Trigger:
 * Allows triggering the broadcast message immediately via HTTP request.
 */
export const triggerBroadcastNow = onRequest(async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  try {
    const force = req.query.force === "true" || req.body?.force === true;
    const result = await executeBulkBroadcast("manual_http_trigger", force);
    res.status(200).json({
      success: true,
      message: "Delegate broadcast executed successfully.",
      result,
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error?.message || String(error),
    });
  }
});

/**
 * 4. Helper HTTP Trigger to seed WhatsApp auth session keys into Firestore:
 */
export const uploadSessionCredentials = onRequest(async (req, res) => {
  try {
    const { creds, keys } = req.body;
    if (!creds) {
      res.status(400).json({ error: "Missing creds in request body" });
      return;
    }
    const docRef = db.collection("whatsapp_sessions").doc("default_session");
    await docRef.set({ creds: JSON.stringify(creds), updatedAt: new Date().toISOString() }, { merge: true });

    if (keys && typeof keys === "object") {
      const batch = db.batch();
      for (const [keyId, keyValue] of Object.entries(keys)) {
        batch.set(docRef.collection("keys").doc(keyId), {
          value: JSON.stringify(keyValue),
          updatedAt: new Date().toISOString(),
        });
      }
      await batch.commit();
    }
    res.status(200).json({ success: true, message: "Session credentials seeded into Firestore." });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || String(err) });
  }
});

/**
 * 5. Dashboard Data API Endpoint:
 * Returns live statistics, list of delegates with delivery status, and broadcast logs for the frontend monitoring UI.
 */
export const getDashboardOverview = onRequest(async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  try {
    const delegatesSnap = await db.collection("delegates").get();
    const delegatesList: Array<{
      id: string;
      name: string;
      phone: string;
      whatsApp: string;
      sanitizedPhone: string;
      welcomeSent: boolean;
      welcomeTimestamp?: string;
    }> = [];

    let welcomeSentCount = 0;

    delegatesSnap.forEach((doc) => {
      const data = doc.data();
      const rawPhone = extractDelegatePhone(data) || "";
      const delegateName = extractDelegateName(data);
      const isSent = !!(data.whatsappWelcomeSent || data.broadcastSent || data.whatsappSent);

      if (isSent) welcomeSentCount++;

      const sanitized = sanitizeToJid(rawPhone);

      delegatesList.push({
        id: doc.id,
        name: delegateName,
        phone: data.phone || "",
        whatsApp: data.whatsApp || "",
        sanitizedPhone: sanitized.e164 || rawPhone,
        welcomeSent: isSent,
        welcomeTimestamp: data.whatsappWelcomeTimestamp || undefined,
      });
    });

    // Fetch latest broadcast audit log
    const logsSnap = await db
      .collection("broadcast_logs")
      .orderBy("timestamp", "desc")
      .limit(5)
      .get();

    const recentLogs: any[] = [];
    logsSnap.forEach((doc) => {
      recentLogs.push({ id: doc.id, ...doc.data() });
    });

    // Check session status in Firestore
    const sessionSnap = await db.collection("whatsapp_sessions").doc("default_session").get();
    const isSessionActive = sessionSnap.exists;

    res.status(200).json({
      success: true,
      timestamp: new Date().toISOString(),
      stats: {
        totalDelegates: delegatesList.length,
        welcomeSentCount,
        welcomePendingCount: delegatesList.length - welcomeSentCount,
        isSessionActive,
        qrCodeDataUrl: sessionSnap.data()?.qrCodeDataUrl || null,
      },
      delegates: delegatesList,
      recentLogs,
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error?.message || String(error),
    });
  }
});

/**
 * 6. Reset Session & Request Fresh QR Code Endpoint:
 * Clears old expired session credentials and initializes a fresh QR code.
 */
export const resetWhatsAppSession = onRequest(async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  try {
    console.log("Resetting WhatsApp session and initializing fresh QR code generation...");
    await clearWhatsAppSession();
    // Trigger fresh client handshake to generate new QR code asynchronously
    getWhatsAppClient(true).catch((e) => console.warn("Background QR init:", e));

    res.status(200).json({
      success: true,
      message: "Session cleared. Fresh QR code is initializing. Check /getQrCode in 5 seconds.",
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

/**
 * 7. Live QR Code HTML & Data Endpoint:
 * Returns the current QR code as an HTML page with image so the user can scan it instantly.
 */
export const getQrCode = onRequest(async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  try {
    const sessionSnap = await db.collection("whatsapp_sessions").doc("default_session").get();
    const dataUrl = sessionSnap.data()?.qrCodeDataUrl;
    const isAuthenticated = sessionSnap.data()?.isAuthenticated;

    if (isAuthenticated) {
      res.setHeader("Content-Type", "text/html");
      res.send(`
        <html>
          <body style="background:#0b0f17;color:#fff;font-family:sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;">
            <h1 style="color:#10b981;">🎉 WhatsApp Connected & Authenticated!</h1>
            <p>Your session is active. Broadcasts are sending automatically.</p>
          </body>
        </html>
      `);
      return;
    }

    if (!dataUrl) {
      // Trigger QR code initialization if missing
      getWhatsAppClient(true).catch((e) => console.warn("Background QR init:", e));
      res.setHeader("Content-Type", "text/html");
      res.send(`
        <html>
          <head><meta http-equiv="refresh" content="3"></head>
          <body style="background:#0b0f17;color:#fff;font-family:sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;">
            <h2>Generating fresh WhatsApp QR Code...</h2>
            <p>Page will refresh automatically in 3 seconds...</p>
          </body>
        </html>
      `);
      return;
    }

    res.setHeader("Content-Type", "text/html");
    res.send(`
      <html>
        <head><meta http-equiv="refresh" content="8"></head>
        <body style="background:#0b0f17;color:#fff;font-family:sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;">
          <h1 style="margin-bottom:10px;">Scan QR Code to Link WhatsApp</h1>
          <p style="color:#94a3b8;margin-bottom:20px;">Open WhatsApp on your phone > Linked Devices > Link a Device</p>
          <div style="background:#fff;padding:16px;border-radius:16px;box-shadow:0 0 30px rgba(0,168,132,0.3);">
            <img src="${dataUrl}" width="300" height="300" />
          </div>
          <p style="color:#64748b;margin-top:20px;font-size:12px;">Refreshes automatically until scanned.</p>
        </body>
      </html>
    `);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

/**
 * 8. Phone Number Pairing Code Endpoint:
 * Allows linking WhatsApp using phone number & 8-character pairing code instead of scanning QR code!
 */
export const requestPairingCode = onRequest(async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  try {
    const rawPhone = (req.query.phone || req.body?.phone || "2348052926468") as string;
    const pairingCode = await requestWhatsAppPairingCode(rawPhone);

    res.setHeader("Content-Type", "text/html");
    res.send(`
      <html>
        <body style="background:#0b0f17;color:#fff;font-family:sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;padding:20px;">
          <h1 style="margin-bottom:10px;">WhatsApp Pairing Code</h1>
          <p style="color:#94a3b8;margin-bottom:20px;text-align:center;">Open WhatsApp on your phone > <b>Linked Devices > Link a Device > Link with phone number instead</b></p>
          <div style="background:#141c28;border:2px solid #00a884;padding:24px 36px;border-radius:16px;box-shadow:0 0 30px rgba(0,168,132,0.4);letter-spacing:6px;font-size:36px;font-weight:800;color:#00a884;font-family:monospace;">
            ${pairingCode}
          </div>
          <p style="color:#64748b;margin-top:20px;font-size:13px;">Enter this code on your phone when prompted.</p>
        </body>
      </html>
    `);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});
