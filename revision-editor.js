import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore, doc, getDoc, getDocs, collection, setDoc, writeBatch, deleteDoc, query, where } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
const $ = id => document.getElementById(id);
let revisions = [];
let newExercises = ["", ""];
let editingRevisionId = null;

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function renderRevisions() {
  $("existingRevisions").innerHTML = revisions.length
    ? revisions.map((item, index) => `
        <article style="padding:12px;margin:9px 0;border:1px solid #cbd5e1;border-radius:10px;background:#fff;">
          <strong>${index + 1}. ${esc(item.title || "مراجعة الاختبار")}</strong>
          <span style="display:block;margin-top:5px;color:#15803d;">منشورة ومتاحة للتلاميذ</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
            <button type="button" class="secondary" data-edit-revision="${esc(item.id)}">✏️ تعديل</button>
            <button type="button" data-delete-revision="${esc(item.id)}" style="background:#fee2e2;color:#991b1b;border:1px solid #fecaca;border-radius:8px;padding:9px 14px;">🗑️ حذف</button>
          </div>
        </article>`).join("")
    : '<p>لا توجد مراجعات منشورة بعد.</p>';
  document.querySelectorAll("[data-edit-revision]").forEach(button => {
    button.onclick = () => loadRevisionForEdit(button.dataset.editRevision);
  });
  document.querySelectorAll("[data-delete-revision]").forEach(button => {
    button.onclick = () => deleteRevision(button.dataset.deleteRevision);
  });
}

async function loadRevisionForEdit(revisionId) {
  try {
    const item = revisions.find(revision => revision.id === revisionId);
    if (!item) return;
    let images;
    if (item.legacy) {
      images = Array.isArray(item.exercises) ? item.exercises : [];
    } else {
      const exerciseSnaps = await Promise.all([1,2].map(number =>
        getDoc(doc(db, "examRevisions", revisionId, "exercises", "exercise" + number))
      ));
      images = exerciseSnaps.map(snap => snap.exists() ? snap.data().imageData : "");
    }
    if (images.some(image => !image)) throw new Error("صور التمرينين غير مكتملة في قاعدة البيانات.");
    editingRevisionId = revisionId;
    $("revisionTitle").value = item.title || "";
    newExercises = images;
    for (let n=1;n<=2;n++) {
      $("preview"+n).src = images[n-1];
      $("preview"+n).style.display = "block";
      $("exercise"+n).value = "";
    }
    $("saveRevision").textContent = "حفظ تعديلات المراجعة";
    $("status").textContent = "وضع التعديل: يمكنك تغيير العنوان أو استبدال أي صورة، ثم حفظ التعديلات.";
    $("revisionTitle").scrollIntoView({behavior:"smooth",block:"center"});
  } catch(error) {
    $("status").textContent = "تعذر فتح المراجعة للتعديل: " + error.message;
  }
}

async function deleteRevision(revisionId) {
  const item = revisions.find(revision => revision.id === revisionId);
  if (!item) return;
  if (!confirm("حذف مراجعة «" + (item.title || "مراجعة الاختبار") + "» نهائياً؟ سيتم حذف صور التمرينين ومحاولات التلاميذ وعلاماتها المرتبطة بها.")) return;
  try {
    const submissionDocs = await getDocs(collection(db, "examRevisionSubmissions"));
    const relatedSubmissions = submissionDocs.docs.filter(d => d.data().revisionId === revisionId);
    for (const submission of relatedSubmissions) {
      const answerDocs = await getDocs(collection(db, "examRevisionSubmissions", submission.id, "answers"));
      for (const answer of answerDocs.docs) await deleteDoc(answer.ref);
      await deleteDoc(submission.ref);
    }
    if (item.legacy) {
      const legacyRef = doc(db, "settings", "examRevision");
      const legacySnap = await getDoc(legacyRef);
      if (legacySnap.exists()) {
        const data = legacySnap.data();
        if (Array.isArray(data.revisions)) {
          await setDoc(legacyRef, { ...data, revisions: data.revisions.filter(entry => entry.id !== revisionId) });
        } else {
          await setDoc(legacyRef, { ...data, published: false });
        }
      }
    } else {
      for (let n=1;n<=2;n++) await deleteDoc(doc(db, "examRevisions", revisionId, "exercises", "exercise"+n));
      await deleteDoc(doc(db, "examRevisions", revisionId));
    }
    revisions = revisions.filter(revision => revision.id !== revisionId);
    renderRevisions();
    $("status").textContent = "تم حذف المراجعة والبيانات المرتبطة بها.";
    if (editingRevisionId === revisionId) resetRevisionForm();
  } catch(error) {
    $("status").textContent = "تعذر حذف المراجعة: " + error.message;
  }
}

function resetRevisionForm() {
  editingRevisionId = null;
  newExercises = ["", ""];
  $("revisionTitle").value = "";
  for (let n=1;n<=2;n++) {
    $("exercise"+n).value = "";
    $("preview"+n).removeAttribute("src");
    $("preview"+n).style.display = "none";
  }
  $("saveRevision").textContent = "نشر مراجعة جديدة";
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
          revisions.push({ ...item, id: item.id, title: item.title, published: true, legacy: true });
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
  $("status").textContent = editingRevisionId ? "جارٍ حفظ تعديلات المراجعة..." : "جارٍ نشر المراجعة الجديدة...";
  try {
    const title = $("revisionTitle").value.trim() || ("مراجعة الاختبار " + (revisions.length + 1));
    if (newExercises.some(image => !image)) throw new Error("أضف صور التمرينين أو اترك الصور الأصلية كما هي أثناء التعديل.");
    if (editingRevisionId) {
      const editingItem = revisions.find(item => item.id === editingRevisionId);
      if (editingItem?.legacy) {
        const legacyRef = doc(db, "settings", "examRevision");
        const legacySnap = await getDoc(legacyRef);
        if (!legacySnap.exists()) throw new Error("لم تعد المراجعة القديمة موجودة.");
        const data = legacySnap.data();
        if (Array.isArray(data.revisions)) {
          const next = data.revisions.map(item => item.id === editingRevisionId
            ? { ...item, title, exercises: newExercises, published: true } : item);
          await setDoc(legacyRef, { ...data, revisions: next });
        } else {
          await setDoc(legacyRef, { ...data, title, exercises: newExercises, published: true });
        }
      } else {
        const batch = writeBatch(db);
        batch.set(doc(db, "examRevisions", editingRevisionId), { title, published: true, updatedAt: Date.now() }, { merge: true });
        for (let n=1;n<=2;n++) batch.set(doc(db, "examRevisions", editingRevisionId, "exercises", "exercise"+n), {
          exerciseNumber:n, imageData:newExercises[n-1], updatedAt:Date.now()
        });
        await batch.commit();
      }
      const index = revisions.findIndex(item => item.id === editingRevisionId);
      if (index >= 0) revisions[index] = { ...revisions[index], title, exercises: editingItem?.legacy ? newExercises : revisions[index].exercises, published:true };
      resetRevisionForm();
      renderRevisions();
      $("status").textContent = "تم حفظ تعديلات المراجعة بنجاح.";
    } else {
      const revisionId = "revision-" + crypto.randomUUID().replace(/-/g, "");
      const batch = writeBatch(db);
      batch.set(doc(db, "examRevisions", revisionId), { title, published:true, updatedAt:Date.now() });
      for (let n=1;n<=2;n++) batch.set(doc(db, "examRevisions", revisionId, "exercises", "exercise"+n), {
        exerciseNumber:n, imageData:newExercises[n-1], updatedAt:Date.now()
      });
      await batch.commit();
      revisions.push({ id:revisionId, title, published:true });
      resetRevisionForm();
      renderRevisions();
      $("status").textContent = "تم نشر المراجعة الجديدة. بقيت المراجعات السابقة محفوظة.";
    }
  } catch(error) {
    console.error("Save revision error:", error);
    $("status").textContent = "تعذر الحفظ: " + error.message;
  } finally {
    button.disabled = false;
  }
};