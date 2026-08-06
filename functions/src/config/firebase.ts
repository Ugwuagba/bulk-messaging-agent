import * as admin from "firebase-admin";

if (!admin.apps.length) {
  admin.initializeApp({
    projectId: process.env.GCP_PROJECT || process.env.GCLOUD_PROJECT || "yalcon2026",
  });
}

export const db = admin.firestore();
export const auth = admin.auth();
export default admin;
