import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore, collection, addDoc, deleteDoc, doc, getDoc, setDoc,
  onSnapshot, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { firebaseConfig } from "./firebase-config.js";

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
const $ = id => document.getElementById(id);

const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));

const terms = { term1: "الفصل الأول", term2: "الفصل الثاني", term3: "الفصل الثالث" };
let allPhotos = [];
let selectedTerm = null;

function formatDate(value) {
  if (!value || typeof value.toDate !== "function") return "";
  return value.toDate().toLocaleDateString("ar-DZ");
}

let bankImagePreview = null;

function ensureBankImagePreview() {
  if (bankImagePreview) return bankImagePreview;
  const overlay = document.createElement("div");
  overlay.id = "bankImagePreview";
  overlay.style.cssText = "position:fixed;inset:0;z-index:10000;background:rgba(5,15,30,.96);display:none;flex-direction:column;align-items:center;justify-content:center;padding:12px;box-sizing:border-box;";
  overlay.innerHTML = `
    <div style="width:100%;max-width:900px;display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;color:#fff;">
      <strong style="font-size:15px;">معاينة الصورة</strong>
      <button type="button" data-preview-close style="border:0;border-radius:9px;padding:9px 14px;background:#fff;color:#173b67;font-weight:800;">إغلاق ✕</button>
    </div>
    <img data-preview-image alt="صورة من بنك الفروض" style="display:block;width:auto;height:auto;max-width:100%;max-height:calc(100dvh - 150px);object-fit:contain;background:#fff;border-radius:8px;">
    <button type="button" data-preview-save style="margin-top:12px;border:0;border-radius:10px;padding:12px 20px;background:#2563eb;color:#fff;font-weight:800;font-size:15px;">⬇ حفظ / مشاركة الصورة</button>
    <p data-preview-status style="margin:8px 0 0;color:#e2e8f0;font-size:12px;text-align:center;"></p>
  `;
  document.body.appendChild(overlay);
  overlay.querySelector("[data-preview-close]").addEventListener("click", () => {
    overlay.style.display = "none";
  });
  overlay.addEventListener("click", event => {
    if (event.target === overlay) overlay.style.display = "none";
  });
  bankImagePreview = overlay;
  return overlay;
}

function openBankImagePreview(photoId, filename) {
  const photo = allPhotos.find(item => item.id === photoId);
  if (!photo?.imageData) {
    alert("تعذر العثور على الصورة. حدّث الصفحة وحاول مجدداً.");
    return;
  }
  const overlay = ensureBankImagePreview();
  overlay.dataset.photoId = photoId;
  overlay.dataset.filename = filename || "exam-image.jpg";
  overlay.querySelector("[data-preview-image]").src = photo.imageData;
  overlay.querySelector("[data-preview-status]").textContent = "";
  overlay.style.display = "flex";
  overlay.querySelector("[data-preview-save]").onclick = () => saveBankImage(photoId, overlay.dataset.filename, overlay);
}

function getExamBankKey(photo) {
  const normalizedTitle = String(photo.title || "فرض أو اختبار").trim().toLocaleLowerCase("ar");
  const source = String(photo.trimester || "") + "|" + normalizedTitle;
  let hash = 2166136261;
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return String(photo.trimester || "term1") + "_" + (hash >>> 0).toString(36);
}

async function recordExamBankDownload(photo) {
  const user = auth.currentUser;
  if (!user || user.isAnonymous || user.email?.trim().toLowerCase() === "afterdark706@gmail.com") return;
  const bankKey = getExamBankKey(photo);
  const downloadRef = doc(db, "examBankDownloads", user.uid + "__" + bankKey);
  const existing = await getDoc(downloadRef);
  if (existing.exists()) return;
  await setDoc(downloadRef, {
    studentUid: user.uid,
    bankKey,
    bankTitle: String(photo.title || "فرض أو اختبار").trim().slice(0, 120),
    trimester: photo.trimester || "term1",
    downloadedAt: serverTimestamp()
  });
}

async function saveBankImage(photoId, filename, overlay) {
  const photo = allPhotos.find(item => item.id === photoId);
  if (!photo?.imageData) {
    alert("تعذر العثور على الصورة. حدّث الصفحة وحاول مجدداً.");
    return;
  }
  const button = overlay.querySelector("[data-preview-save]");
  const status = overlay.querySelector("[data-preview-status]");
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "جارٍ تجهيز الصورة...";
  status.textContent = "";

  // Open a blank tab immediately from the user's tap. If native sharing is
  // unavailable, this tab displays the image so Android users can long-press it.
  const imageWindow = window.open("about:blank", "_blank");
  try {
    const response = await fetch(photo.imageData);
    if (!response.ok) throw new Error("تعذر تجهيز ملف الصورة.");
    const blob = await response.blob();
    const safeFilename = filename || "exam-image.jpg";
    const file = new File([blob], safeFilename, { type: blob.type || "image/jpeg" });

    // Prefer the browser's built-in Web Share API; no Capacitor plugin required.
    let shared = false;
    try {
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          title: safeFilename,
          text: "صورة من بنك الفروض والاختبارات - Kadri_Class",
          files: [file]
        });
        shared = true;
        if (imageWindow && !imageWindow.closed) imageWindow.close();
        status.textContent = "تم فتح قائمة المشاركة.";
      }
    } catch (shareError) {
      if (shareError?.name !== "AbortError") {
        console.warn("Browser share unavailable; opening image for manual save:", shareError);
      } else {
        if (imageWindow && !imageWindow.closed) imageWindow.close();
        status.textContent = "تم إلغاء المشاركة.";
      }
    }

    if (!shared && shareErrorWasNotCancelled(status)) {
      const imageUrl = URL.createObjectURL(blob);
      if (imageWindow && !imageWindow.closed) {
        imageWindow.document.open();
        imageWindow.document.write('<!doctype html><html lang="ar"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
          safeFilename.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])) +
          '</title><style>body{margin:0;background:#111;display:flex;align-items:center;justify-content:center;min-height:100vh}img{max-width:100%;max-height:100vh;object-fit:contain}</style></head><body><img alt="الصورة — اضغط مطولاً لحفظها"></body></html>');
        imageWindow.document.close();
        imageWindow.document.querySelector("img").src = imageUrl;
      } else {
        // Fallback for browsers that block popups: trigger a standard download.
        const link = document.createElement("a");
        link.href = imageUrl;
        link.download = safeFilename;
        link.click();
      }
      status.textContent = "افتحَت الصورة. اضغط عليها مطولاً في الهاتف ثم اختر حفظ الصورة.";
      setTimeout(() => URL.revokeObjectURL(imageUrl), 5 * 60 * 1000);
    }

    try { await recordExamBankDownload(photo); }
    catch (trackingError) { console.warn("Exam-bank download tracking failed:", trackingError); }
  } catch (error) {
    if (imageWindow && !imageWindow.closed) imageWindow.close();
    console.error("Exam bank image save error:", error);
    status.textContent = "تعذر تجهيز الصورة. حاول مجدداً.";
    alert("تعذر حفظ الصورة: " + (error.message || "خطأ غير معروف"));
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

function shareErrorWasNotCancelled(statusElement) {
  return statusElement.textContent !== "تم إلغاء المشاركة.";
}
function renderPublicGallery() {
  const gallery = $("bankGallery");
  if (!gallery) return;

  const photos = allPhotos.filter(photo => photo.trimester === selectedTerm)
    .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));

  // Sort image filenames naturally so photo1, photo2, photo10 appear in numeric order.
  const filenameCollator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  const sortPhotosByFilename = items => items.sort((a, b) =>
    filenameCollator.compare(String(a.fileName || ""), String(b.fileName || "")) ||
    (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0)
  );

  document.querySelectorAll("[data-bank-term]").forEach(button => {
    const active = button.dataset.bankTerm === selectedTerm;
    button.style.background = active ? "#173b67" : "";
    button.style.color = active ? "#fff" : "";
  });

  if (!selectedTerm) {
    gallery.innerHTML = '<p class="muted small">اختر فصلاً لعرض الفروض والاختبارات.</p>';
    return;
  }

  if (!photos.length) {
    gallery.innerHTML = '<p class="muted small">لا توجد صور مضافة في هذا الفصل حالياً.</p>';
    return;
  }

  // Group every photo by its exam title within the selected trimester,
  // including older uploads that were added in separate batches.
  const groups = new Map();
  photos.forEach(photo => {
    const titleKey = String(photo.title || "فرض أو اختبار").trim().toLocaleLowerCase("ar");
    if (!groups.has(titleKey)) groups.set(titleKey, []);
    groups.get(titleKey).push(photo);
  });

  gallery.innerHTML = Array.from(groups.entries()).map(([titleKey, groupPhotos], groupIndex) => {
    sortPhotosByFilename(groupPhotos);
    const first = groupPhotos[0];
    const safeTitle = escapeHtml(first.title || "فرض أو اختبار");
    const safeDate = escapeHtml(formatDate(groupPhotos[0].groupCreatedAt || groupPhotos[0].createdAt));
    const safeGroupId = "exam-title-" + groupIndex;
    const count = groupPhotos.length;
    const images = groupPhotos.map((photo, index) => {
      const safeFile = escapeHtml((photo.fileName || (first.title || "exam") + "-" + (index + 1))
        .replace(/[\\/:*?"<>|]/g, "-"));
      return '<div style="padding:12px 0;border-top:1px solid #e2eaf5;">' +
        '<img src="' + photo.imageData + '" alt="' + safeTitle + ' - ' + (index + 1) + '" loading="lazy" ' +
        'style="display:block;width:100%;height:auto;max-height:850px;object-fit:contain;border-radius:9px;background:#f3f7fd;">' +
        '<button type="button" data-bank-download="' + escapeHtml(photo.id) + '" data-bank-filename="' + safeFile + '" class="secondary" ' +
        'style="display:inline-block;margin-top:10px;padding:9px 14px;border-radius:9px;font-weight:700;">⬇ تنزيل الصورة ' + (index + 1) + '</button></div>';
    }).join("");

    return '<article style="border:1px solid #dbe6f3;border-radius:14px;padding:13px;margin:12px 0;background:#fff;">' +
      '<button type="button" data-exam-group="' + safeGroupId + '" aria-expanded="false" ' +
      'style="width:100%;display:flex;justify-content:space-between;align-items:center;gap:10px;text-align:right;background:#f3f7fd;color:#173b67;padding:14px;border-radius:10px;">' +
      '<span><strong>' + safeTitle + '</strong><small style="display:block;color:#718096;font-weight:400;margin-top:3px;">' +
      count + ' صورة' + (safeDate ? ' • أحدث إضافة: ' + safeDate : '') + '</small></span><span data-group-arrow>＋</span></button>' +
      '<div data-group-content hidden style="padding:4px 8px 0;">' + images + '</div></article>';
  }).join("");
  // Open a screen-fitted preview; save through native Share on Android and Blob download on web.
  gallery.querySelectorAll("[data-bank-download]").forEach(button => {
    button.addEventListener("click", () => openBankImagePreview(button.dataset.bankDownload, button.dataset.bankFilename));
  });

  gallery.querySelectorAll("[data-exam-group]").forEach(button => {
    button.addEventListener("click", () => {
      const content = button.nextElementSibling;
      const isOpen = button.getAttribute("aria-expanded") === "true";
      button.setAttribute("aria-expanded", String(!isOpen));
      content.hidden = isOpen;
      const arrow = button.querySelector("[data-group-arrow]");
      if (arrow) arrow.textContent = isOpen ? "＋" : "−";
    });
  });
}

document.querySelectorAll("[data-bank-term]").forEach(button => {
  button.addEventListener("click", () => {
    selectedTerm = button.dataset.bankTerm;
    renderPublicGallery();
  });
});

onSnapshot(collection(db, "examBank"), snapshot => {
  allPhotos = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
  renderPublicGallery();
  renderAdminList();
}, error => {
  const gallery = $("bankGallery");
  if (gallery) gallery.innerHTML = '<p class="muted small">تعذر تحميل المكتبة حالياً. حاول مجدداً لاحقاً.</p>';
  console.error("Exam bank read error:", error);
});

function renderAdminList() {
  const list = $("bankAdminList");
  if (!list) return;

  const currentTerm = $("bankTrimester")?.value || "term1";
  const photos = allPhotos.filter(photo => photo.trimester === currentTerm)
    .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));

  if (!photos.length) {
    list.innerHTML = '<p class="muted small">لا توجد صور في هذا الفصل بعد.</p>';
    return;
  }

  const groups = new Map();
  photos.forEach(photo => {
    const key = String(photo.title || "فرض أو اختبار").trim().toLocaleLowerCase("ar");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(photo);
  });

  list.innerHTML = Array.from(groups.entries()).map(([key, groupPhotos], groupIndex) => {
    sortPhotosByFilename(groupPhotos);
    const title = escapeHtml(groupPhotos[0].title || "فرض أو اختبار");
    const contentId = "bank-admin-group-" + groupIndex;
    const items = groupPhotos.map((photo, index) =>
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;border-top:1px solid #e2eaf5;padding:9px 4px;">' +
      '<span style="min-width:0;overflow-wrap:anywhere;">' + escapeHtml(photo.fileName || ("الصورة " + (index + 1))) + '</span>' +
      '<button type="button" class="secondary" data-bank-delete="' + escapeHtml(photo.id) + '">حذف الصورة</button></div>'
    ).join("");

    return '<article style="border:1px solid #dbe6f3;border-radius:12px;padding:10px;margin:10px 0;background:#fff;">' +
      '<button type="button" data-bank-admin-group="' + contentId + '" aria-expanded="false" ' +
      'style="width:100%;display:flex;justify-content:space-between;align-items:center;gap:10px;text-align:right;background:#f3f7fd;color:#173b67;padding:12px;border-radius:9px;">' +
      '<span><strong>' + title + '</strong><small style="display:block;color:#718096;font-weight:400;margin-top:3px;">' + groupPhotos.length + ' صورة</small></span>' +
      '<span data-admin-group-arrow>＋</span></button>' +
      '<div id="' + contentId + '" hidden style="padding:4px 8px 0;">' + items + '</div></article>';
  }).join("");

  list.querySelectorAll("[data-bank-admin-group]").forEach(button => {
    button.addEventListener("click", () => {
      const content = list.querySelector("#" + button.dataset.bankAdminGroup);
      const isOpen = button.getAttribute("aria-expanded") === "true";
      button.setAttribute("aria-expanded", String(!isOpen));
      content.hidden = isOpen;
      const arrow = button.querySelector("[data-admin-group-arrow]");
      if (arrow) arrow.textContent = isOpen ? "＋" : "−";
    });
  });

  list.querySelectorAll("[data-bank-delete]").forEach(button => {
    button.addEventListener("click", async () => {
      if (!confirm("هل تريد حذف هذه الصورة نهائياً؟")) return;
      button.disabled = true;
      try {
        await deleteDoc(doc(db, "examBank", button.dataset.bankDelete));
      } catch (error) {
        alert("تعذر حذف الصورة: " + error.message);
        button.disabled = false;
      }
    });
  });
}

$("bankTrimester")?.addEventListener("change", renderAdminList);

function fileToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("تعذرت قراءة الصورة."));
    reader.readAsDataURL(blob);
  });
}

async function compressPhoto(file) {
  if (!file.type.startsWith("image/")) throw new Error("اختر ملفات صور فقط.");
  if (typeof createImageBitmap !== "function") throw new Error("يرجى تحديث المتصفح لدعم ضغط الصور.");

  const bitmap = await createImageBitmap(file);
  let width = bitmap.width;
  let height = bitmap.height;
  const maxSide = 1500;

  if (Math.max(width, height) > maxSide) {
    const scale = maxSide / Math.max(width, height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }

  while (true) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { alpha: false });
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);

    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.78));
    if (blob && blob.size <= 480 * 1024) {
      bitmap.close?.();
      return fileToDataUrl(blob);
    }

    if (width <= 750 || height <= 750) {
      bitmap.close?.();
      throw new Error("حجم الصورة كبير بعد الضغط. اختر صورة أصغر.");
    }

    width = Math.round(width * 0.82);
    height = Math.round(height * 0.82);
  }
}

const uploadButton = $("uploadBankBtn");
if (uploadButton) {
  onAuthStateChanged(auth, user => {
    const isTeacher = !!user && !user.isAnonymous &&
      user.providerData.some(provider => provider.providerId === "password");
    const panel = $("examBankAdmin");
    if (panel) panel.classList.toggle("hidden", !isTeacher);
    if (!isTeacher && $("bankUploadStatus")) $("bankUploadStatus").textContent = "";
  });

  uploadButton.addEventListener("click", async () => {
    const files = Array.from($("bankPhotos")?.files || []);
    const title = $("bankTitle")?.value.trim() || "";
    const trimester = $("bankTrimester")?.value || "term1";
    const status = $("bankUploadStatus");

    if (!files.length) { status.textContent = "اختر صورة واحدة على الأقل."; return; }
    if (files.length > 8) { status.textContent = "يمكن رفع 8 صور كحد أقصى في كل مرة."; return; }
    if (!terms[trimester]) { status.textContent = "اختر فصلاً صحيحاً."; return; }

    uploadButton.disabled = true;
    let uploaded = 0;
    const groupId = (crypto.randomUUID ? crypto.randomUUID() :
      "group-" + Date.now() + "-" + Math.random().toString(36).slice(2));
    const groupTitle = title || "فرض أو اختبار";
    const groupCreatedAt = serverTimestamp();
    try {
      for (let i = 0; i < files.length; i++) {
        status.textContent = "جارٍ ضغط ورفع الصورة " + (i + 1) + " من " + files.length + "...";
        const imageData = await compressPhoto(files[i]);
        await addDoc(collection(db, "examBank"), {
          title: groupTitle,
          groupId,
          groupCreatedAt,
          trimester,
          imageData,
          fileName: files[i].name.slice(0, 180),
          createdAt: serverTimestamp()
        });
        uploaded++;
      }
      status.textContent = "تم رفع " + uploaded + " صورة بنجاح.";
      $("bankPhotos").value = "";
      $("bankTitle").value = "";
    } catch (error) {
      status.textContent = "تم رفع " + uploaded + " صورة. تعذر إكمال الرفع: " + error.message;
    } finally {
      uploadButton.disabled = false;
    }
  });
}
