/**
 * Kadri_Class event-to-GitHub notification bridge.
 *
 * Deploy as a Cloudflare Worker. Configure secrets:
 *   GITHUB_TOKEN       Fine-grained PAT with Actions: write on Kadri199/MyExam
 *   GITHUB_REPOSITORY Kadri199/MyExam
 *   FIREBASE_PROJECT_ID my-exam-45cac
 *
 * Optional variable:
 *   GITHUB_WORKFLOW_ID push-notifications.yml
 *
 * The browser sends a Firebase ID token; the Worker verifies it with Google's
 * tokeninfo endpoint and enforces which account role may request each event.
 */
const TEACHER_EMAIL = "afterdark706@gmail.com";
const ALLOWED_EVENTS = {
  pupil_profile_created: "student",
  pupil_submission_created: "student",
  wazifa_published: "teacher",
  teacher_announcement: "teacher",
  manual_pupil_reminder: "teacher",
  challenge_invitation_sent: "student"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "Authorization, Content-Type",
      "cache-control": "no-store"
    }
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return json({ ok: true });
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

    const auth = request.headers.get("Authorization") || "";
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (!match) return json({ error: "Firebase sign-in required" }, 401);

    if (!env.FIREBASE_WEB_API_KEY) {
      return json({ error: "Firebase verification is not configured" }, 503);
    }

    let identity;
    try {
      // Firebase ID tokens are verified through Identity Toolkit, not OAuth tokeninfo.
      const verify = await fetch(
        "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" +
          encodeURIComponent(env.FIREBASE_WEB_API_KEY),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ idToken: match[1] })
        }
      );
      const verification = await verify.json().catch(() => ({}));
      const firebaseUser = verification.users && verification.users[0];
      if (!verify.ok || !firebaseUser || !firebaseUser.localId || !firebaseUser.email) {
        return json({ error: "Invalid or expired Firebase token" }, 401);
      }
      identity = {
        sub: firebaseUser.localId,
        email: firebaseUser.email
      };
    } catch {
      return json({ error: "Could not verify sign-in" }, 502);
    }

    let body;
    try { body = await request.json(); }
    catch { return json({ error: "Invalid JSON" }, 400); }

    const eventType = String(body.event_type || "");
    const requiredRole = ALLOWED_EVENTS[eventType];
    if (!requiredRole) return json({ error: "Unsupported notification event" }, 400);

    const email = String(identity.email || "").trim().toLowerCase();
    const actualRole = email === TEACHER_EMAIL ? "teacher" : "student";
    if (actualRole !== requiredRole) return json({ error: "This account cannot trigger that event" }, 403);

    const data = body.data && typeof body.data === "object" ? body.data : {};
    const eventData = { uid: identity.sub };

    // Only accept bounded, non-sensitive metadata. The notification worker
    // reads pupil details and announcement/test text from Firestore itself.
    if (eventType === "challenge_invitation_sent" && typeof data.invitationId === "string") {
      eventData.invitationId = data.invitationId.slice(0, 140);
    }
    if (eventType === "pupil_submission_created" && typeof data.testId === "string") {
      eventData.testId = data.testId.slice(0, 120);
    }
    if (eventType === "wazifa_published" && typeof data.testId === "string") {
      eventData.testId = data.testId.slice(0, 120);
    }
    if (eventType === "teacher_announcement" && typeof data.announcementId === "string") {
      eventData.announcementId = data.announcementId.slice(0, 140);
    }

    if (!env.GITHUB_TOKEN || !env.GITHUB_REPOSITORY) {
      return json({ error: "Notification bridge is not configured" }, 503);
    }

    const workflow = env.GITHUB_WORKFLOW_ID || "push-notifications.yml";
    const githubResponse = await fetch(
      "https://api.github.com/repos/" + env.GITHUB_REPOSITORY +
      "/actions/workflows/" + encodeURIComponent(workflow) + "/dispatches",
      {
        method: "POST",
        headers: {
          "authorization": "Bearer " + env.GITHUB_TOKEN,
          "accept": "application/vnd.github+json",
          "content-type": "application/json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "Kadri-Class-Notification-Bridge"
        },
        body: JSON.stringify({
          ref: "main",
          inputs: {
            event_type: eventType,
            event_data: JSON.stringify(eventData)
          }
        })
      }
    );

    if (githubResponse.status !== 204) {
      const detail = await githubResponse.text();
      console.error("GitHub workflow dispatch failed:", githubResponse.status, detail);
      return json({ error: "Could not start notification workflow" }, 502);
    }

    return json({ ok: true, queued: true }, 202);
  }
};
