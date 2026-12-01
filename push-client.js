import { Capacitor } from "https://esm.sh/@capacitor/core@7.4.3";
import { PushNotifications } from "https://esm.sh/@capacitor/push-notifications@7.0.2";
import { getMessaging, getToken, onMessage, isSupported } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js";
import { getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore, doc, runTransaction, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const VAPID_KEY = "BEuDLpWGSl8H_c9WCqyd5h3Ip4m5HtwZoxW8--Toexb1sF13o_udKISDIfP0vQS8PNlfxM1bvlpr-hA8gxknwAg";
function getServices() {
  const app = getApp();
  return { app, db: getFirestore(app), auth: getAuth(app) };
}

async function saveToken(token, role, platform) {
  const { db, auth } = getServices();
  const user = auth.currentUser;
  if (!user || !token) throw new Error("سجّل الدخول أولاً ثم أعد المحاولة.");

  // One canonical Firestore document per FCM endpoint/token, independent
  // of account or role. Preserve multiple account associations on shared devices.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const docId = [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
  const deviceRef = doc(db, "pushDevices", docId);

  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(deviceRef);
    const data = snapshot.exists() ? snapshot.data() : {};
    const registrations = Array.isArray(data.registrations)
      ? [...data.registrations]
      : (data.uid ? [{ uid: data.uid, role: data.role || "student", platform: data.platform || "unknown" }] : []);
    const nextRegistration = { uid: user.uid, role, platform };
    const key = item => item.uid + "|" + item.role;
    const byIdentity = new Map(registrations
      .filter(item => item && typeof item.uid === "string" && typeof item.role === "string")
      .map(item => [key(item), item]));
    byIdentity.set(key(nextRegistration), nextRegistration);
    const merged = [...byIdentity.values()];

    transaction.set(deviceRef, {
      token,
      registrations: merged,
      uids: [...new Set(merged.map(item => item.uid))],
      roles: [...new Set(merged.map(item => item.role))],
      platform,
      updatedAt: serverTimestamp()
    }, { merge: true });
  });
}

async function enableNative(role) {
  let permission = await PushNotifications.checkPermissions();
  if (permission.receive !== "granted") permission = await PushNotifications.requestPermissions();
  if (permission.receive !== "granted") throw new Error("لم تسمح بإرسال الإشعارات. يمكنك تفعيلها من إعدادات الهاتف.");
  await PushNotifications.createChannel({ id: "kadri-class", name: "Kadri_Class", description: "تنبيهات Kadri_Class", importance: 5, visibility: 1, vibration: true });
  await PushNotifications.addListener("pushNotificationReceived", notification => {
    console.info("Kadri_Class notification received:", notification.title || "");
  });
  await PushNotifications.addListener("pushNotificationActionPerformed", action => {
    const target = action.notification?.data?.url;
    if (typeof target === "string" && target.startsWith("https://kadri199.github.io/MyExam/")) {
      window.location.href = target;
    }
  });
  await new Promise(async (resolve, reject) => {
    await PushNotifications.addListener("registration", async ({ value }) => {
      try {
        await saveToken(value, role, "android");
        document.dispatchEvent(new CustomEvent("kadri-push-enabled"));
        resolve();
      } catch (error) {
        console.error("Saving Android push token failed:", error);
        reject(error);
      }
    });
    await PushNotifications.addListener("registrationError", error => {
      console.error("Android push registration error:", error);
      reject(new Error("تعذر تسجيل الإشعارات على هذا الجهاز."));
    });
    await PushNotifications.register();
  });
}

async function enableWeb(role) {
  if (!("Notification" in window) || !("serviceWorker" in navigator)) {
    throw new Error("هذا المتصفح لا يدعم الإشعارات.");
  }
  let permission = Notification.permission;
  if (permission === "default") permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("لم تسمح بإرسال الإشعارات. يمكنك تفعيلها من إعدادات الهاتف.");
  const registration = await navigator.serviceWorker.register("./service-worker.js");
  if (!(await isSupported())) throw new Error("خدمة الإشعارات غير مدعومة في هذا المتصفح.");
  const { app } = getServices();
  const messaging = getMessaging(app);
  const token = await getToken(messaging, { vapidKey: VAPID_KEY, serviceWorkerRegistration: registration });
  if (!token) throw new Error("لم يتم إنشاء رمز الإشعارات. حاول مجدداً.");
  await saveToken(token, role, "web");
  onMessage(messaging, payload => {
    const title = payload.notification?.title || "Kadri_Class";
    const options = {
      body: payload.notification?.body || "",
      icon: "./app-icon.jpg",
      data: payload.data || {}
    };
    navigator.serviceWorker.ready.then(reg => reg.showNotification(title, options));
  });
}

export async function hasKadriNotificationPermission() {
  if (Capacitor.isNativePlatform()) {
    const permission = await PushNotifications.checkPermissions();
    return permission.receive === "granted";
  }
  return "Notification" in window && Notification.permission === "granted";
}

export async function enableKadriNotifications(role) {
  if (Capacitor.isNativePlatform()) return enableNative(role);
  return enableWeb(role);
}

window.enableKadriNotifications = enableKadriNotifications;
