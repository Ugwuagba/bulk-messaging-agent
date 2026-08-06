import fs from "fs";
import path from "path";
import { db } from "../config/firebase";

/**
 * Script to upload local WhatsApp session files directly into Firestore `whatsapp_sessions` collection.
 * This guarantees that serverless Cloud Functions have full access to your authenticated WhatsApp login session!
 */
async function uploadSessionToFirestore() {
  console.log("Uploading local WhatsApp session credentials to Firestore 'whatsapp_sessions'...");

  const sessionDir = path.resolve(__dirname, "../../whatsapp_session");

  if (!fs.existsSync(sessionDir)) {
    console.error("Local session directory './whatsapp_session' does not exist.");
    process.exit(1);
  }

  const docRef = db.collection("whatsapp_sessions").doc("default_session");
  const keysRef = docRef.collection("keys");

  const files = fs.readdirSync(sessionDir);
  console.log(`Found ${files.length} session files to sync.`);

  const batch = db.batch();

  for (const file of files) {
    const filePath = path.join(sessionDir, file);
    const content = fs.readFileSync(filePath, "utf-8");

    if (file === "creds.json") {
      batch.set(
        docRef,
        {
          creds: content,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
    } else {
      const keyName = file.replace(".json", "");
      const keyDoc = keysRef.doc(keyName);
      batch.set(keyDoc, {
        value: content,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  await batch.commit();
  console.log("🎉 SUCCESS! All WhatsApp session credentials uploaded to Firestore `whatsapp_sessions`!");
  process.exit(0);
}

uploadSessionToFirestore().catch((err) => {
  console.error("Failed to upload session credentials:", err);
  process.exit(1);
});
