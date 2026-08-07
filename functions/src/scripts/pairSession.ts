import { db } from "../config/firebase";
import { getWhatsAppClient } from "../services/whatsappClient";

/**
 * Pair Session Helper Script
 * Clears stale session credentials, generates a fresh QR code,
 * and saves new session keys into Firestore once scanned.
 */
async function runPairing() {
  console.log("Starting WhatsApp pairing script...");
  console.log("Clearing stale session credentials from Firestore `whatsapp_sessions`...\n");

  try {
    const docRef = db.collection("whatsapp_sessions").doc("default_session");
    await docRef.delete();

    console.log("Connecting to WhatsApp via Baileys and listening for authentication QR code...\n");

    const socket = await getWhatsAppClient(true);

    socket.ev.on("connection.update", (update) => {
      const { connection } = update;
      if (connection === "open") {
        console.log("\n=======================================================");
        console.log("🎉 SUCCESS! WhatsApp Session Authenticated & Persisted!");
        console.log("Credentials saved directly to Firestore `whatsapp_sessions`.");
        console.log("=======================================================\n");
        process.exit(0);
      }
    });
  } catch (error) {
    console.error("Pairing script encountered an error:", error);
    process.exit(1);
  }
}

runPairing();
