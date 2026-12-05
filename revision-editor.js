import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore, doc, getDoc, setDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
const $ = id => document.getElementById(id);
let revisions = [];
let newExercises = ["", ""];

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function renderRevisions() {
  $("existingRevisions").innerHTML = revisions.length
    ? revisions.map((item, index) => `
        <article style="padding:12px;margin:9px 0;border:1px solid #cbd5e1;border-radius:10px;">
          <strong>${index + 1}. ${esc(item.title || "مراجعة الاختبار")}</strong>
          <span style="display:block;margin-top:5px;color:#15803d;">منشورة ومتاحة للتلاميذ</span>
        </article>`).join("")
    : '<p>لا توجد مراجعات منشورة بعد.</p>';
}

function compress(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith("image/")) return reject(new Error("اختر صورة صحيحة."));
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, 1400 / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob(blob => {
        if (!blob) return reject(new Error("تعذر ضغط الصورة."));
        if (blob.size > 850 * 1024) return reject(new Error("الصورة كبيرة؛ اختر صورة أصغر."));
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      }, "image/jpeg", 0.78);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("تعذر قراءة الصورة.")); };
    img.src = url;
  });
}

for (let n = 1; n <= 2; n++) {
  $("exercise" + n).onchange = async event => {
    try {
      newExercises[n - 1] = await compress(event.target.files[0]);
      $("preview" + n).src = newExercises[n - 1];
      $("preview" + n).style.display = "block";
    } catch (error) {
      $("status").textContent = error.message;
      event.target.value = "";
    }
  };
}

onAuthStateChanged(auth, async user => {
  if (!user || user.isAnonymous || user.email?.toLowerCase() !== "afterdark706@gmail.com") {
    $("loginMessage").classList.remove("hidden");
    return;
  }
  $("revisionApp").classList.remove("hidden");
  try {
    const snap = await getDoc(doc(db, "settings", "examRevision"));
    if (snap.exists()) {
      const data = snap.data();
      if (Array.isArray(data.revisions)) {
        revisions = data.revisions;
      } else if (Array.isArray(data.exercises) && data.exercises.length === 2 && data.published !== false) {
        revisions = [{
          id: "revision-legacy",
          title: data.title || "مراجعة الاختبار",
          exercises: data.exercises,
          published: true,
          updatedAt: data.updatedAt || Date.now()
        }];
      }
    }
    renderRevisions();
  } catch (error) {
    $("status").textContent = "تعذر تحميل المراجعات: " + error.message;
  }
});

$("saveRevision").onclick = async () => {
  if (auth.currentUser?.email?.toLowerCase() !== "afterdark706@gmail.com") return;
  const button = $("saveRevision");
  button.disabled = true;
  $("status").textContent = "جارٍ نشر المراجعة الجديدة...";
  try {
    const title = $("revisionTitle").value.trim() || ("مراجعة الاختبار " + (revisions.length + 1));
    if (newExercises.some(image => !image)) throw new Error("أضف صورة التمرينين قبل النشر.");
    revisions.push({
      id: "revision-" + crypto.randomUUID().replace(/-/g, ""),
      title,
      exercises: [...newExercises],
      updatedAt: Date.now(),
      published: true
    });
    await setDoc(doc(db, "settings", "examRevision"), {
      revisions,
      updatedAt: Date.now(),
      published: true
    });
    newExercises = ["", ""];
    $("revisionTitle").value = "";
    for (let n = 1; n <= 2; n++) {
      $("exercise" + n).value = "";
      $("preview" + n).removeAttribute("src");
      $("preview" + n).style.display = "none";
    }
    renderRevisions();
    $("status").textContent = "تم نشر المراجعة الجديدة. بقيت المراجعات السابقة محفوظة.";
  } catch (error) {
    // Do not leave an unsaved item in the in-memory list.
    if (revisions.length && revisions[revisions.length - 1]?.exercises?.[0] === newExercises[0]) revisions.pop();
    $("status").textContent = "تعذر النشر: " + error.message;
  } finally {
    button.disabled = false;
  }
};