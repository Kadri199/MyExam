const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");

initializeApp();

const TEACHER_EMAIL = "afterdark706@gmail.com";

exports.deleteStudentAccount = onCall(
  { region: "us-central1", timeoutSeconds: 540, memory: "512MiB" },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "يجب تسجيل الدخول أولاً.");
    }

    const callerEmail = String(request.auth.token.email || "").trim().toLowerCase();
    const provider = request.auth.token.firebase?.sign_in_provider;
    if (callerEmail !== TEACHER_EMAIL || provider !== "password") {
      throw new HttpsError("permission-denied", "هذه العملية مخصصة لحساب الأستاذ فقط.");
    }

    const uid = typeof request.data?.uid === "string" ? request.data.uid.trim() : "";
    if (!uid || uid.length > 128 || uid === request.auth.uid) {
      throw new HttpsError("invalid-argument", "معرّف حساب التلميذ غير صالح.");
    }

    const db = getFirestore();
    const auth = getAuth();

    // Verify that the target is a student account, not another privileged account.
    let targetUser;
    try {
      targetUser = await auth.getUser(uid);
    } catch (error) {
      if (error.code === "auth/user-not-found") {
        // Continue cleaning orphaned Firestore records for an already-missing Auth user.
        targetUser = null;
      } else {
        console.error("Unable to inspect target Auth user:", error);
        throw new HttpsError("internal", "تعذر التحقق من حساب التلميذ.");
      }
    }

    if (targetUser && String(targetUser.email || "").toLowerCase() === TEACHER_EMAIL) {
      throw new HttpsError("permission-denied", "لا يمكن حذف حساب الأستاذ.");
    }

    try {
      const submissionQuery = await db.collection("submissions")
        .where("studentUid", "==", uid).get();
      const submissionRefs = new Map(
        submissionQuery.docs.map((snapshot) => [snapshot.id, snapshot.ref])
      );
      const legacySubmission = db.collection("submissions").doc(uid);
      const legacySubmissionSnap = await legacySubmission.get();
      if (legacySubmissionSnap.exists) submissionRefs.set(uid, legacySubmission);

      // recursiveDelete also removes nested images and any future subcollections.
      for (const ref of submissionRefs.values()) {
        await db.recursiveDelete(ref);
      }

      const rankingQuery = await db.collection("publicRankings")
        .where("studentUid", "==", uid).get();
      const rankingRefs = new Map(
        rankingQuery.docs.map((snapshot) => [snapshot.id, snapshot.ref])
      );
      const legacyRanking = db.collection("publicRankings").doc(uid);
      const legacyRankingSnap = await legacyRanking.get();
      if (legacyRankingSnap.exists) rankingRefs.set(uid, legacyRanking);
      for (const ref of rankingRefs.values()) {
        await ref.delete();
      }

      const devices = await db.collection("pushDevices").where("uid", "==", uid).get();
      for (const device of devices.docs) {
        await device.ref.delete();
      }

      await db.collection("studentProfiles").doc(uid).delete();

      // Delete the Authentication identity last, after its Firestore data is gone.
      if (targetUser) {
        await auth.deleteUser(uid);
      }

      return { success: true, authAccountDeleted: Boolean(targetUser) };
    } catch (error) {
      console.error("Student account deletion failed:", { uid, error });
      throw new HttpsError(
        "internal",
        "تعذر إكمال حذف الحساب وبياناته. أعد المحاولة أو راجع سجلات Cloud Functions."
      );
    }
  }
);
