import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore, doc, getDoc, getDocs, collection, setDoc, writeBatch } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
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
      let quality = 0.72;
      const encode = () => canvas.toBlob(blob => {
        if (!blob) return reject(new Error("تعذر ضغط الصورة."));
        if (blob.size > 650 * 1024 && quality > 0.35) {
          quality -= 0.08;
          encode();
          return;
        }
        if (blob.size > 650 * 1024) return reject(new Error("الصورة كبيرة؛ اختر صورة أصغر."));
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      }, "image/jpeg", quality);
      encode();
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
    const snapshot = await getDocs(collection(db, "examRevisions"));
    revisions = snapshot.docs.map(item => ({ id: item.id, ...item.data() }))
      .filter(item => item.published !== false);

    // Include older revisions saved in the previous single-document format.
    const legacySnap = await getDoc(doc(db, "settings", "examRevision"));
    if (legacySnap.exists()) {
      const data = legacySnap.data();
      const oldItems = Array.isArray(data.revisions)
        ? data.revisions
        : (Array.isArray(data.exercises) && data.exercises.length === 2
            ? [{ id: "revision-legacy", title: data.title, exercises: data.exercises, published: data.published }]
            : []);
      for (const item of oldItems) {
        if (item?.id && item.published !== false && !revisions.some(existing => existing.id === item.id)) {
          revisions.push({ id: item.id, title: item.title, published: true, legacy: true });
        }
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
    const revisionId = "revision-" + crypto.randomUUID().replace(/-/g, "");
    const batch = writeBatch(db);
    batch.set(doc(db, "examRevisions", revisionId), {
      title,
      published: true,
      updatedAt: Date.now()
    });
    for (let n = 1; n <= 2; n++) {
      batch.set(doc(db, "examRevisions", revisionId, "exercises", "exercise" + n), {
        exerciseNumber: n,
        imageData: newExercises[n - 1],
        updatedAt: Date.now()
      });
    }
    await batch.commit();
    revisions.push({ id: revisionId, title, published: true });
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
    console.error("Publish revision error:", error);
    $("status").textContent = "تعذر النشر: " + error.message;
  } finally {
    button.disabled = false;
  }
};