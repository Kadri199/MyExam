import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

// Replace this URL after deploying notification-trigger-worker.js to Cloudflare.
const NOTIFICATION_TRIGGER_URL = "https://myexam-push-trigger.la3raba-9adri.workers.dev";

export async function triggerKadriNotification(eventType, data = {}) {
  const user = getAuth().currentUser;
  if (!user) throw new Error("يجب تسجيل الدخول أولاً.");
  if (NOTIFICATION_TRIGGER_URL.includes("SET-WORKER-NAME")) {
    throw new Error("جسر الإشعارات لم يُنشر بعد على Cloudflare.");
  }
  const idToken = await user.getIdToken();
  const response = await fetch(NOTIFICATION_TRIGGER_URL, {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + idToken,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ event_type: eventType, data })
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || "تعذر تشغيل إرسال الإشعار.");
  }
  return response.json();
}
