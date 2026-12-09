const admin = require("firebase-admin");

async function main() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON secret is missing.");
  const serviceAccount = JSON.parse(raw);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
  const db = admin.firestore();
  const messaging = admin.messaging();
  // Account deletion requests are processed only during a manual maintenance run,
  // never during one of the five event-triggered notification runs.
  if (!process.env.EVENT_TYPE) {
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

      // Remove this pupil's registration from each device, but preserve any
      // other account/role registered on a shared device (for example the teacher).
      const allDeviceDocs = await db.collection("pushDevices").get();
      for (const deviceDoc of allDeviceDocs.docs) {
        const deviceData = deviceDoc.data();
        const registrations = Array.isArray(deviceData.registrations)
          ? deviceData.registrations
          : (deviceData.uid ? [{ uid: deviceData.uid, role: deviceData.role || "student", platform: deviceData.platform || "unknown" }] : []);
        const remaining = registrations.filter(registration => registration.uid !== uid);
        if (remaining.length === registrations.length) continue;
        if (!remaining.length) {
          await deviceDoc.ref.delete();
        } else {
          await deviceDoc.ref.set({
            registrations: remaining,
            uids: [...new Set(remaining.map(item => item.uid))],
            roles: [...new Set(remaining.map(item => item.role))],
            uid: remaining[0].uid,
            role: remaining[0].role
          }, { merge: true });
        }
      }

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

  }

  const now = Date.now();
  const schedulerRef = db.doc("settings/pushScheduler");
  const scheduler = {}; // Legacy scheduled notifications are disabled.

  // Load device tokens only when a notification is actually due.
  // Scheduled checks that have nothing to send consume no pushDevices reads.
  const devicesByRole = new Map();
  let teacherDevices = null;
  async function getDevices(role = null) {
    const cacheKey = role || "all";
    if (devicesByRole.has(cacheKey)) return devicesByRole.get(cacheKey);
    let devicesQuery = db.collection("pushDevices");
    if (role) devicesQuery = devicesQuery.where("role", "==", role);
    const devicesSnap = await devicesQuery.get();
    const tokenGroups = new Map();
    for (const deviceDoc of devicesSnap.docs) {
      const data = deviceDoc.data();
      const token = typeof data.token === "string" ? data.token.trim() : "";
      if (token.length <= 20) continue;
      const registrations = Array.isArray(data.registrations)
        ? data.registrations
        : (data.uid ? [{ uid: data.uid, role: data.role || "student", platform: data.platform || "unknown" }] : []);
      const group = tokenGroups.get(token) || { refs: [], registrations: [] };
      group.refs.push(deviceDoc.ref);
      group.registrations.push(...registrations);
      tokenGroups.set(token, group);
    }
    const devices = [...tokenGroups.entries()].map(([token, group]) => {
      const registrations = [...new Map(
        group.registrations
          .filter(item => item && typeof item.uid === "string" && item.uid && typeof item.role === "string")
          .map(item => [item.uid + "|" + item.role, {
            uid: item.uid, role: item.role, platform: item.platform || "unknown"
          }])
      ).values()];
      return { token, ref: group.refs[0], refs: group.refs, registrations };
    });
    devicesByRole.set(cacheKey, devices);
    return devices;
  }
  async function getTeacherDevices() {
    if (teacherDevices) return teacherDevices;
    teacherDevices = (await getDevices("teacher")).filter(device =>
      device.registrations.some(item => item.role === "teacher") &&
      !device.registrations.some(item => item.role === "student")
    );
    return teacherDevices;
  }

  async function sendAll(title, body, tag, targetDevices = null, targetUrl = "https://kadri199.github.io/MyExam/", targetRole = null) {
    if (!targetDevices) targetDevices = await getDevices();
    // Defensive token-level deduplication, even if unexpected legacy records remain.
    targetDevices = [...new Map(targetDevices
      .filter(device => typeof device.token === "string" && device.token.length > 20)
      .map(device => [device.token, device])).values()];
    // No audience means no send attempt: skip creating an empty pushReports entry.
    // Keep the event's sent-at marker unset so it can be retried if a teacher device is later registered.
    if (targetDevices.length === 0) {
      console.log(tag + ": no target devices; skipping push report.");
      return 0;
    }
    let success = 0;
    let failure = 0;
    const invalidRefs = [];
    const failureReasons = {};
    const pupilStats = new Map();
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
      failure += response.failureCount;
      response.responses.forEach((result, index) => {
        const device = batch[index];
        (device.registrations || []).filter(registration => registration.role === "student").forEach(registration => {
          const uid = registration.uid;
          if (!uid) return;
          const current = pupilStats.get(uid) || { successCount: 0, failureCount: 0, failureReasons: {} };
          if (result.success) {
            current.successCount++;
          } else {
            current.failureCount++;
            const code = result.error?.code || "unknown";
            current.failureReasons[code] = (current.failureReasons[code] || 0) + 1;
          }
          pupilStats.set(uid, current);
        });
        if (!result.success) {
          const code = result.error?.code || "unknown";
          failureReasons[code] = (failureReasons[code] || 0) + 1;
          if ([
            "messaging/registration-token-not-registered",
            "messaging/invalid-registration-token"
          ].includes(code)) invalidRefs.push(...(device.refs || [device.ref]));
        }
      });
    }
    if (invalidRefs.length) {
      const batch = db.batch();
      invalidRefs.forEach(ref => batch.delete(ref));
      await batch.commit();
    }
    const recipientResults = await Promise.all([...pupilStats.entries()].map(async ([uid, stats]) => {
      let name = "تلميذ";
      let studentClass = "";
      try {
        const profile = await db.collection("studentProfiles").doc(uid).get();
        if (profile.exists) {
          name = profile.data().name || name;
          studentClass = profile.data().studentClass || "";
        }
      } catch (error) {
        console.warn("Could not load pupil name for push report:", uid, error.message);
      }
      return {
        uid,
        name,
        studentClass,
        status: stats.successCount > 0 ? "success" : "failure",
        successCount: stats.successCount,
        failureCount: stats.failureCount,
        failureReasons: stats.failureReasons
      };
    }));
    if (targetRole === "student") {
      const allPupils = await db.collection("studentProfiles").get();
      allPupils.docs.forEach(profileDoc => {
        if (pupilStats.has(profileDoc.id)) return;
        const profile = profileDoc.data();
        recipientResults.push({
          uid: profileDoc.id,
          name: profile.name || "تلميذ",
          studentClass: profile.studentClass || "",
          status: "no_device",
          successCount: 0,
          failureCount: 0,
          failureReasons: {}
        });
      });
    }
    recipientResults.sort((a, b) =>
      (a.studentClass || "").localeCompare(b.studentClass || "") ||
      (a.name || "").localeCompare(b.name || "", "ar")
    );
    const report = {
      title,
      tag,
      recipientResults,
      targetCount: targetDevices.length,
      successCount: success,
      failureCount: failure,
      invalidTokenCount: invalidRefs.length,
      failureReasons,
      sentAt: admin.firestore.FieldValue.serverTimestamp()
    };
    await db.collection("pushReports").add(report);
    console.log(tag + ": Firebase accepted " + success + "/" + targetDevices.length +
      " device(s); failed: " + failure + "; invalid tokens removed: " + invalidRefs.length);
    return success;
  }

  // Event-triggered notification mode. This path sends only the five
  // notification types explicitly approved for MyExam.
  const eventType = process.env.EVENT_TYPE || "";
  if (eventType) {
    let eventData = {};
    try { eventData = JSON.parse(process.env.EVENT_DATA || "{}"); }
    catch { throw new Error("EVENT_DATA must be valid JSON."); }

    const pupilDevices = await getDevices("student");
    const teacherOnlyDevices = await getTeacherDevices();
    const uid = typeof eventData.uid === "string" ? eventData.uid : "";

    if (eventType === "pupil_profile_created") {
      if (!uid) throw new Error("Missing pupil UID for profile-created event.");
      const profileSnap = await db.collection("studentProfiles").doc(uid).get();
      if (!profileSnap.exists) throw new Error("New pupil profile was not found.");
      const profile = profileSnap.data();
      if (profile.teacherProfilePushSentAt) {
        console.log("New-profile teacher alert already sent; skipping:", uid);
        return;
      }
      const profileSent = await sendAll(
        "👤 تسجيل تلميذ جديد",
        (profile.name || "تلميذ جديد") +
          (profile.studentClass ? " — " + profile.studentClass : "") +
          " أنشأ حساباً جديداً على Kadri_Class.",
        "profile-created-" + uid,
        teacherOnlyDevices
      );
      if (profileSent > 0) {
        await profileSnap.ref.update({
          teacherProfilePushSentAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    } else if (eventType === "pupil_submission_created") {
      if (!uid || typeof eventData.testId !== "string") {
        throw new Error("Missing pupil UID or Wazifa ID for submission event.");
      }
      const submissionId = uid + "__" + eventData.testId;
      const submissionSnap = await db.collection("submissions").doc(submissionId).get();
      if (!submissionSnap.exists) throw new Error("Pupil submission was not found.");
      const submission = submissionSnap.data();
      if (submission.teacherPushSentAt) {
        console.log("Submission teacher alert already sent; skipping:", submissionId);
        return;
      }
      const submissionSent = await sendAll(
        "📝 إجابة جديدة من تلميذ",
        (submission.name || "تلميذ") +
          (submission.studentClass ? " — " + submission.studentClass : "") +
          " أرسل " + (submission.testName || "إجابة الوظيفة") + ".",
        "submission-created-" + submissionId,
        teacherOnlyDevices
      );
      if (submissionSent > 0) {
        await submissionSnap.ref.update({
          teacherPushSentAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    } else if (eventType === "wazifa_published") {
      if (typeof eventData.testId !== "string") throw new Error("Missing published Wazifa ID.");
      const testSnap = await db.collection("examTests").doc(eventData.testId).get();
      if (!testSnap.exists) throw new Error("Published Wazifa was not found.");
      const test = testSnap.data();
      if (test.pupilPushSentAt) {
        console.log("Wazifa publication alert already sent; skipping:", eventData.testId);
        return;
      }
      const wazifaSent = await sendAll(
        "📘 وظيفة جديدة متاحة",
        (test.title || "تم نشر وظيفة جديدة") + " — ادخل إلى Kadri_Class وابدأ الحل. بالتوفيق! ✏️",
        "wazifa-published-" + eventData.testId,
        pupilDevices,
        undefined,
        "student"
      );
      if (wazifaSent > 0) {
        await testSnap.ref.update({
          pupilPushSentAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    } else if (eventType === "teacher_announcement") {
      if (typeof eventData.announcementId !== "string") throw new Error("Missing announcement ID.");
      const announcementSnap = await db.collection("announcements").doc(eventData.announcementId).get();
      if (!announcementSnap.exists) throw new Error("Published announcement was not found.");
      const announcement = announcementSnap.data();
      if (announcement.pushLastSentAt) {
        console.log("Announcement push already sent; skipping:", eventData.announcementId);
        return;
      }
      const announcementSent = await sendAll(
        "📢 " + (announcement.title || "إعلان من الأستاذ"),
        announcement.message || "",
        "teacher-announcement-" + eventData.announcementId,
        pupilDevices,
        undefined,
        "student"
      );
      if (announcementSent > 0) {
        await announcementSnap.ref.update({
          pushLastSentAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    } else if (eventType === "challenge_invitation_sent") {
      if (!uid || typeof eventData.invitationId !== "string") {
        throw new Error("Missing sender UID or challenge invitation ID.");
      }
      const invitationRef = db.collection("duelInvitations").doc(eventData.invitationId);
      const invitationSnap = await invitationRef.get();
      if (!invitationSnap.exists) throw new Error("Challenge invitation was not found.");
      const invitation = invitationSnap.data();
      if (invitation.fromUid !== uid || invitation.status !== "pending") {
        throw new Error("Challenge invitation is not pending or sender does not match.");
      }
      const createdAt = invitation.createdAt?.toMillis?.() ?? 0;
      if (!createdAt || Date.now() - createdAt > 30 * 1000 || createdAt > Date.now() + 5000) {
        throw new Error("Challenge invitation has expired.");
      }
      if (invitation.pushSentAt) {
        console.log("Challenge push already sent; skipping:", eventData.invitationId);
        return;
      }
      const targetUid = invitation.toUid;
      const targetDevices = (await getDevices("student")).filter(device =>
        (device.registrations || []).some(registration =>
          registration.role === "student" && registration.uid === targetUid
        )
      );
      const sent = await sendAll(
        "⚔️ وصلك تحدٍّ جديد!",
        (invitation.fromName || "أحد زملائك") + " يتحدّاك في مسابقة رياضيات لمدة 3 دقائق. افتح Kadri_Class لقبول التحدّي!",
        "duel-invitation-" + eventData.invitationId,
        targetDevices
      );
      if (sent > 0) {
        await invitationRef.update({
          pushSentAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    } else if (eventType === "manual_pupil_reminder") {
      await sendAll(
        "🏆 هيا يا أبطال Kadri_Class!",
        "افتح التطبيق وتابع ترتيبك، نافس زملاءك، واعمل على تحسين نتيجتك. التفوق ينتظرك! 💪",
        "manual-pupil-reminder-" + now,
        pupilDevices,
        undefined,
        "student"
      );
    } else {
      throw new Error("Unsupported EVENT_TYPE: " + eventType);
    }

    console.log("Event-triggered notification completed:", eventType);
    return;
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
      await getTeacherDevices()
    );
  }

  if (process.env.SEND_TEST_PUSH === "true") {
    await sendAll(
      "🔔 اختبار إشعارات Kadri_Class",
      "إذا وصلتك هذه الرسالة، فقد نجح إرسال الإشعارات إلى جهازك.",
      "manual-test-" + now
    );
  }

  // Manual diagnostics are the only non-event sends allowed.
  // All routine, daily and legacy release notifications remain disabled.
  if (!process.env.EVENT_TYPE) {
    console.log("Manual test finished; no routine notifications will run.");
    return;
  }

  // One-time Wazifa 4 announcement for registered pupil devices only.
  if (process.env.SEND_WAZIFA4_RELEASE_PUSH === "true") {
    if (scheduler.wazifa4ReleasePushSent === "v1") {
      console.log("Wazifa 4 release notification already sent; skipping.");
    } else {
      const pupilDevices = (await getDevices()).filter(device => {
        const registrations = Array.isArray(device.registrations)
          ? device.registrations
          : (device.uid ? [{ uid: device.uid, role: device.role || "student" }] : []);
        return registrations.some(item => item.role === "student");
      });
      const sent = await sendAll(
        "📘 وظيفة 4 متاحة الآن",
        "تم نشر الوظيفة 4 في الرياضيات. ادخل إلى ملفك الشخصي في Kadri_Class، وستجد الوظيفة جاهزة للإنجاز. بالتوفيق! ✏️",
        "wazifa4-release-v1",
        pupilDevices,
        undefined,
        "student"
      );
      if (sent > 0) {
        await schedulerRef.set({ wazifa4ReleasePushSent: "v1" }, { merge: true });
        console.log("Wazifa 4 announcement sent to " + sent + " pupil device(s).");
      } else {
        console.log("No registered pupil devices received the Wazifa 4 notification; one-time flag remains unset.");
      }
    }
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
        await getDevices(),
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

  // Keep the general daily reminder for days without an active exam.
  // During an active exam, its dedicated 19:00 reminder replaces this message
  // so pupils do not receive two notifications at the same time.
  let hasActiveExamToday = false;
  const dailyMetaSnap = await db.doc("settings/exams").get();
  const dailyActiveTestId = dailyMetaSnap.exists ? (dailyMetaSnap.data().activeTestId || "") : "";
  if (dailyActiveTestId) {
    const dailyExamSnap = await db.collection("examTests").doc(dailyActiveTestId).get();
    if (dailyExamSnap.exists) {
      const dailyExam = dailyExamSnap.data();
      const dailyStartAt = Number(dailyExam.startAt);
      const dailyEndAt = Number(dailyExam.endAt);
      hasActiveExamToday = Number.isFinite(dailyStartAt) && Number.isFinite(dailyEndAt) &&
        now >= dailyStartAt && now <= dailyEndAt;
    }
  }
  if (localHour >= 19 && scheduler.lastDailyDate !== localDate && !hasActiveExamToday) {
    const sent = await sendAll(
      "🌙 تذكير يومي من Kadri_Class",
      "لا تنسَ زيارة Kadri_Class اليوم! اطّلع على ترتيبك وترتيب زملائك، وتابع تقدمك نحو التفوق. 🏆",
      "daily-" + localDate
    );
    if (sent > 0) await schedulerRef.set({ lastDailyDate: localDate }, { merge: true });
  }

  // Daily reminder for whichever exam is currently published.
  // It runs at 19:00 Algeria time and repeats once per local day only while
  // the active exam's configured startAt/endAt window is open.
  const examsMeta = dailyMetaSnap.exists ? dailyMetaSnap.data() : {};
  const activeTestId = typeof examsMeta.activeTestId === "string" ? examsMeta.activeTestId : "";
  if (activeTestId && localHour >= 19) {
    const activeExamSnap = await db.collection("examTests").doc(activeTestId).get();
    if (activeExamSnap.exists) {
      const activeExam = activeExamSnap.data();
      const startAt = Number(activeExam.startAt);
      const endAt = Number(activeExam.endAt);
      const isWithinExamPeriod =
        Number.isFinite(startAt) && Number.isFinite(endAt) &&
        now >= startAt && now <= endAt;

      const dailyExamPushKey = activeTestId + "|" + localDate;
      if (isWithinExamPeriod && scheduler.lastActiveExamDailyPushKey !== dailyExamPushKey) {
        const submittedSnap = await db.collection("submissions")
          .where("testId", "==", activeTestId)
          .get();
        const submittedUids = new Set(
          submittedSnap.docs.map(item => item.data().studentUid).filter(Boolean)
        );

        // Teacher-only devices always remain eligible. Pupil devices are
        // eligible only while at least one registered pupil has not submitted.
        // A mixed teacher+pupil token is deliberately excluded to avoid leaking
        // teacher-targeted notifications to a pupil on a shared device.
        const activeExamDevices = (await getDevices()).filter(device => {
          const registrations = Array.isArray(device.registrations)
            ? device.registrations
            : (device.uid ? [{ uid: device.uid, role: device.role || "student" }] : []);
          const hasTeacher = registrations.some(item => item.role === "teacher");
          const hasPupil = registrations.some(item => item.role === "student");
          if (hasTeacher) return !hasPupil;
          return registrations.some(item =>
            item.role === "student" && item.uid && !submittedUids.has(item.uid)
          );
        });

        const examTitle = String(activeExam.title || examsMeta.tests?.find(item => item.id === activeTestId)?.title || "الوظيفة النشطة");
        const sent = await sendAll(
          "📝 تذكير: " + examTitle,
          "ما زالت " + examTitle + " متاحة. ادخل إلى ملفك الشخصي وأكمل إجاباتك قبل انتهاء مدتها.",
          "active-exam-daily-" + activeTestId + "-" + localDate,
          activeExamDevices
        );
        if (sent > 0) {
          await schedulerRef.set({
            lastActiveExamDailyPushKey: dailyExamPushKey,
            lastActiveExamDailyPushAt: admin.firestore.FieldValue.serverTimestamp()
          }, { merge: true });
        }
      } else if (!isWithinExamPeriod) {
        console.log("Active exam is outside its configured period; daily push skipped:", activeTestId);
      }
    } else {
      console.log("Active exam document not found; daily push skipped:", activeTestId);
    }
  }

  // Notify teacher devices once for every newly registered pupil profile.
  // Establish a baseline on first deployment so existing profiles do not trigger a flood.
  const profilePushStart = scheduler.teacherProfilePushStartedAt?.toMillis?.() ?? 0;
  if (!profilePushStart) {
    await schedulerRef.set({
      teacherProfilePushStartedAt: admin.firestore.Timestamp.fromMillis(now)
    }, { merge: true });
    console.log("Teacher new-profile alerts initialized; existing profiles will not be replayed.");
  } else if ((await getTeacherDevices()).length) {
    const profilesSnap = await db.collection("studentProfiles")
      .where("createdAt", ">=", admin.firestore.Timestamp.fromMillis(profilePushStart)).get();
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
        await getTeacherDevices()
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
  const announcementsSnap = await db.collection("announcements")
    .where("createdAt", ">=", admin.firestore.Timestamp.fromMillis(now - 24 * 60 * 60 * 1000)).get();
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
