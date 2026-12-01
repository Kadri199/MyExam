const admin = require("firebase-admin");

async function main() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON secret is missing.");
  const serviceAccount = JSON.parse(raw);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
  const db = admin.firestore();
  const messaging = admin.messaging();
  // Process teacher-approved pupil account deletions using the existing
  // GitHub Actions service account. This avoids paid Cloud Functions entirely.
  const deletionRequests = await db.collection("accountDeletionRequests")
    .where("status", "==", "pending").limit(10).get();

  for (const requestDoc of deletionRequests.docs) {
    const requestRef = requestDoc.ref;
    const requestData = requestDoc.data();
    const uid = typeof requestData.uid === "string" ? requestData.uid.trim() : "";
    try {
      await requestRef.update({
        status: "processing",
        startedAt: admin.firestore.FieldValue.serverTimestamp(),
        error: admin.firestore.FieldValue.delete()
      });

      if (!uid || uid !== requestDoc.id || uid.length > 128) {
        throw new Error("Invalid pupil UID in deletion request.");
      }

      // Re-check the requesting identity on the trusted server.
      const requester = await admin.auth().getUser(requestData.requestedBy);
      const requesterEmail = String(requester.email || "").trim().toLowerCase();
      if (requesterEmail !== "afterdark706@gmail.com" ||
          !requester.providerData.some(provider => provider.providerId === "password")) {
        throw new Error("Deletion request was not created by the authorised teacher.");
      }

      let targetUser = null;
      try {
        targetUser = await admin.auth().getUser(uid);
      } catch (error) {
        if (error.code !== "auth/user-not-found") throw error;
      }
      if (targetUser && String(targetUser.email || "").trim().toLowerCase() === "afterdark706@gmail.com") {
        throw new Error("Refusing to delete the teacher account.");
      }

      const submissions = await db.collection("submissions")
        .where("studentUid", "==", uid).get();
      const submissionRefs = new Map(submissions.docs.map(item => [item.id, item.ref]));
      const legacySubmission = db.collection("submissions").doc(uid);
      const legacySnap = await legacySubmission.get();
      if (legacySnap.exists) submissionRefs.set(uid, legacySubmission);
      for (const ref of submissionRefs.values()) await db.recursiveDelete(ref);

      const rankings = await db.collection("publicRankings")
        .where("studentUid", "==", uid).get();
      const rankingRefs = new Map(rankings.docs.map(item => [item.id, item.ref]));
      const legacyRanking = db.collection("publicRankings").doc(uid);
      const legacyRankingSnap = await legacyRanking.get();
      if (legacyRankingSnap.exists) rankingRefs.set(uid, legacyRanking);
      for (const ref of rankingRefs.values()) await ref.delete();

      const devices = await db.collection("pushDevices").where("uid", "==", uid).get();
      for (const device of devices.docs) await device.ref.delete();

      await db.collection("studentProfiles").doc(uid).delete();
      if (targetUser) await admin.auth().deleteUser(uid);

      await requestRef.update({
        status: "completed",
        completedAt: admin.firestore.FieldValue.serverTimestamp(),
        authAccountDeleted: Boolean(targetUser)
      });
      console.log("Secure pupil account deletion completed:", uid);
    } catch (error) {
      console.error("Secure pupil account deletion failed:", uid, error);
      await requestRef.update({
        status: "failed",
        error: String(error.message || "Unknown deletion error").slice(0, 300),
        failedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }
  }

  const now = Date.now();
  const schedulerRef = db.doc("settings/pushScheduler");
  const schedulerSnap = await schedulerRef.get();
  const scheduler = schedulerSnap.exists ? schedulerSnap.data() : {};

  const devicesSnap = await db.collection("pushDevices").get();
  const devices = devicesSnap.docs.map(d => ({ ref: d.ref, ...d.data() })).filter(d => typeof d.token === "string" && d.token.length > 20);
  const teacherDevices = devices.filter(device => device.role === "teacher");

  async function sendAll(title, body, tag, targetDevices = devices, targetUrl = "https://kadri199.github.io/MyExam/") {
    if (!targetDevices.length) {
      console.log("No registered devices; skipped:", tag);
      return 0;
    }
    let success = 0;
    const invalidRefs = [];
    for (let i = 0; i < targetDevices.length; i += 500) {
      const batch = targetDevices.slice(i, i + 500);
      const response = await messaging.sendEachForMulticast({
        tokens: batch.map(d => d.token),
        notification: { title, body },
        data: { source: tag, url: targetUrl },
        android: { priority: "high", notification: { channelId: "kadri-class", sound: "default" } },
        webpush: { headers: { Urgency: "high" }, notification: { icon: "https://kadri199.github.io/MyExam/app-icon.jpg", tag } }
      });
      success += response.successCount;
      response.responses.forEach((result, index) => {
        if (!result.success && [
          "messaging/registration-token-not-registered",
          "messaging/invalid-registration-token"
        ].includes(result.error?.code)) invalidRefs.push(batch[index].ref);
      });
    }
    if (invalidRefs.length) {
      const batch = db.batch();
      invalidRefs.forEach(ref => batch.delete(ref));
      await batch.commit();
    }
    console.log(tag + ": delivered to " + success + " device(s); invalid tokens removed: " + invalidRefs.length);
    return success;
  }

  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Algiers", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date(now));
  const part = key => parts.find(p => p.type === key)?.value;
  const localDate = part("year") + "-" + part("month") + "-" + part("day");
  const localHour = Number(part("hour"));

  if (process.env.SEND_TEACHER_TEST === "true") {
    await sendAll(
      "🔔 اختبار إشعارات الأستاذ",
      "إذا وصلتك هذه الرسالة، فقد نجح إرسال إشعارات الأستاذ إلى هذا الجهاز.",
      "teacher-test-" + now,
      teacherDevices
    );
  }

  if (process.env.SEND_TEST_PUSH === "true") {
    await sendAll(
      "🔔 اختبار إشعارات Kadri_Class",
      "إذا وصلتك هذه الرسالة، فقد نجح إرسال الإشعارات إلى جهازك.",
      "manual-test-" + now
    );
  }

  // One-time Geometry Adventure release announcement for all registered devices.
  if (process.env.SEND_GAME_RELEASE_PUSH === "true") {
    if (scheduler.geometryAdventureReleasePushSent === "v1") {
      console.log("Geometry Adventure release notification already sent; skipping.");
    } else {
      const sent = await sendAll(
        "🎮 لعبة جديدة: مغامرة الهندسة",
        "انطلقت مغامرة الهندسة على Kadri_Class! اختبر مهاراتك وافتح المراحل الخمس. ابدأ المغامرة الآن! 📐",
        "geometry-adventure-release-v1",
        devices,
        "https://kadri199.github.io/MyExam/geometry-adventure.html"
      );
      if (sent > 0) {
        await schedulerRef.set({ geometryAdventureReleasePushSent: "v1" }, { merge: true });
        console.log("Geometry Adventure release notification sent to " + sent + " device(s).");
      } else {
        console.log("No registered devices received the release notification; one-time flag remains unset.");
      }
    }
  }

  // Daily 19:00 reminder (Algeria time). GitHub's scheduler polls every five minutes.
  if (localHour >= 19 && scheduler.lastDailyDate !== localDate) {
    const sent = await sendAll(
      "🌙 تذكير يومي من Kadri_Class",
      "لا تنسَ زيارة Kadri_Class اليوم! اطّلع على ترتيبك وترتيب زملائك، وتابع تقدمك نحو التفوق. 🏆",
      "daily-" + localDate
    );
    if (sent > 0) await schedulerRef.set({ lastDailyDate: localDate }, { merge: true });
  }

  // One-time alert when Wazifa 3 is the active published test.
  const examsSnap = await db.doc("settings/exams").get();
  const activeTestId = examsSnap.exists ? (examsSnap.data().activeTestId || "") : "";
  if (activeTestId === "wazifa3" && scheduler.lastWazifa3Notified !== "wazifa3") {
    // Exclude pupils who have already submitted Wazifa 3; keep teacher devices eligible.
    const submittedSnap = await db.collection("submissions")
      .where("testId", "==", "wazifa3")
      .get();
    const submittedUids = new Set(
      submittedSnap.docs.map(doc => doc.data().studentUid).filter(Boolean)
    );
    const wazifa3Devices = devices.filter(device =>
      device.role === "teacher" || !submittedUids.has(device.uid)
    );
    const sent = await sendAll(
      "📝 تم نشر الوظيفة 03",
      "الوظيفة 03 متاحة الآن على Kadri_Class. ادخل إلى ملفك الشخصي وابدأ الإنجاز!",
      "wazifa3",
      wazifa3Devices
    );
    if (sent > 0) await schedulerRef.set({ lastWazifa3Notified: "wazifa3" }, { merge: true });
  }

  // Notify teacher devices once for every newly registered pupil profile.
  // Establish a baseline on first deployment so existing profiles do not trigger a flood.
  const profilePushStart = scheduler.teacherProfilePushStartedAt?.toMillis?.() ?? 0;
  if (!profilePushStart) {
    await schedulerRef.set({
      teacherProfilePushStartedAt: admin.firestore.Timestamp.fromMillis(now)
    }, { merge: true });
    console.log("Teacher new-profile alerts initialized; existing profiles will not be replayed.");
  } else if (teacherDevices.length) {
    const profilesSnap = await db.collection("studentProfiles").get();
    const newProfiles = profilesSnap.docs.filter(doc => {
      const data = doc.data();
      const createdAt = data.createdAt?.toMillis?.() ?? 0;
      return createdAt >= profilePushStart && !data.teacherProfilePushSentAt;
    });

    for (const profileDoc of newProfiles) {
      const item = profileDoc.data();
      const pupilName = item.name || "تلميذ جديد";
      const className = item.studentClass || "";
      const sent = await sendAll(
        "👤 تسجيل تلميذ جديد",
        pupilName + (className ? " — " + className : "") + " أنشأ حساباً جديداً على Kadri_Class.",
        "new-pupil-profile-" + profileDoc.id,
        teacherDevices
      );
      if (sent > 0) {
        await profileDoc.ref.update({
          teacherProfilePushSentAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    }
  }

  // Send each recent announcement push notification only once.
  // pushLastSentAt is retained as the sent marker for existing announcements.
  const announcementsSnap = await db.collection("announcements").get();
  for (const announcementDoc of announcementsSnap.docs) {
    const item = announcementDoc.data();
    const createdAt = item.createdAt?.toMillis?.() ?? 0;
    const lastSentAt = item.pushLastSentAt?.toMillis?.() ?? 0;
    if (!createdAt || now - createdAt > 24 * 60 * 60 * 1000) continue;
    if (lastSentAt) {
      console.log("Announcement push already sent; skipping:", announcementDoc.id);
      continue;
    }
    const sent = await sendAll(
      "📢 " + (item.title || "إشعار هام من الأستاذ"),
      item.message || "",
      "announcement-" + announcementDoc.id
    );
    if (sent > 0) {
      await announcementDoc.ref.update({ pushLastSentAt: admin.firestore.FieldValue.serverTimestamp() });
    }
  }
}

main().catch(error => {
  console.error("Push notification job failed:", error);
  process.exitCode = 1;
});
