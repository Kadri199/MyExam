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

function closeBankImagePreview() {
  if (!bankImagePreview) return;
  bankImagePreview.style.display = "none";
  bankImagePreview.dataset.historyOpen = "false";
}

function ensureBankImagePreview() {
  if (bankImagePreview) return bankImagePreview;
  const overlay = document.createElement("div");
  overlay.id = "bankImagePreview";
  overlay.style.cssText = "position:fixed;inset:0;z-index:10000;background:#07111f;display:none;flex-direction:column;padding:0;box-sizing:border-box;overflow:hidden;";
  overlay.innerHTML = `
    <div style="flex:0 0 auto;min-height:52px;width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;box-sizing:border-box;background:#10243d;color:#fff;">
      <strong style="font-size:14px;">معاينة الصورة</strong>
      <button type="button" data-preview-close style="border:0;border-radius:8px;padding:9px 13px;background:#fff;color:#173b67;font-weight:800;">رجوع ✕</button>
    </div>
    <div data-image-viewport style="flex:1 1 auto;min-height:0;width:100%;overflow:hidden;display:block;position:relative;box-sizing:border-box;padding:0;background:#07111f;overscroll-behavior:contain;touch-action:none;direction:ltr;">
      <img data-preview-image alt="صورة التمرين" draggable="false" style="display:block;position:absolute;top:0;left:0;flex:none;width:auto;height:auto;max-width:none;max-height:none;object-fit:fill;user-select:none;-webkit-user-drag:none;touch-action:none;">
    </div>
    <div style="flex:0 0 auto;padding:7px 10px calc(7px + env(safe-area-inset-bottom));text-align:center;background:#10243d;color:#dbeafe;font-size:12px;">
      قرّب إصبعين من بعضهما أو أبعدهما للتكبير والتصغير، واسحب الصورة لتحريكها
    </div>
  `;
  document.body.appendChild(overlay);
  const viewport = overlay.querySelector("[data-image-viewport]");
  const image = overlay.querySelector("[data-preview-image]");
  let zoom = 1;
  let baseWidth = 0;
  let baseHeight = 0;
  let offsetX = 0;
  let offsetY = 0;
  const pointers = new Map();
  let lastPinchDistance = 0;
  let lastTapTime = 0;

  const clampOffsets = () => {
    const scaledWidth = baseWidth * zoom;
    const scaledHeight = baseHeight * zoom;
    offsetX = scaledWidth <= viewport.clientWidth
      ? (viewport.clientWidth - scaledWidth) / 2
      : Math.min(0, Math.max(viewport.clientWidth - scaledWidth, offsetX));
    offsetY = scaledHeight <= viewport.clientHeight
      ? (viewport.clientHeight - scaledHeight) / 2
      : Math.min(0, Math.max(viewport.clientHeight - scaledHeight, offsetY));
  };
  const paintImage = () => {
    image.style.width = baseWidth + "px";
    image.style.height = baseHeight + "px";
    image.style.maxWidth = "none";
    image.style.maxHeight = "none";
    image.style.margin = "0";
    image.style.transformOrigin = "0 0";
    image.style.transform = "translate3d(" + offsetX + "px," + offsetY + "px,0) scale(" + zoom + ")";
  };
  const fitImage = () => {
    if (!image.naturalWidth || !viewport.clientWidth || !viewport.clientHeight) return;
    const fit = Math.min(viewport.clientWidth / image.naturalWidth, viewport.clientHeight / image.naturalHeight);
    baseWidth = image.naturalWidth * fit;
    baseHeight = image.naturalHeight * fit;
    zoom = 1;
    offsetX = (viewport.clientWidth - baseWidth) / 2;
    offsetY = (viewport.clientHeight - baseHeight) / 2;
    paintImage();
  };
  const distanceBetween = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const zoomAt = (nextZoom, focalX, focalY) => {
    const imageX = (focalX - offsetX) / zoom;
    const imageY = (focalY - offsetY) / zoom;
    zoom = Math.max(1, Math.min(8, nextZoom));
    offsetX = focalX - imageX * zoom;
    offsetY = focalY - imageY * zoom;
    clampOffsets();
    paintImage();
  };
  const resetZoom = () => fitImage();

  viewport.addEventListener("pointerdown", event => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    const rect = viewport.getBoundingClientRect();
    pointers.set(event.pointerId, { x: event.clientX - rect.left, y: event.clientY - rect.top });
    try { viewport.setPointerCapture(event.pointerId); } catch (_) {}
    if (pointers.size === 2) {
      const pair = Array.from(pointers.values());
      lastPinchDistance = distanceBetween(pair[0], pair[1]);
    } else if (pointers.size === 1) {
      const now = Date.now();
      if (now - lastTapTime < 320) {
        const point = Array.from(pointers.values())[0];
        zoomAt(zoom > 1 ? 1 : 2.5, point.x, point.y);
        pointers.clear();
        lastPinchDistance = 0;
        lastTapTime = 0;
        return;
      }
      lastTapTime = now;
    }
  });

  viewport.addEventListener("pointermove", event => {
    if (!pointers.has(event.pointerId)) return;
    event.preventDefault();
    const rect = viewport.getBoundingClientRect();
    const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const previous = pointers.get(event.pointerId);
    pointers.set(event.pointerId, point);
    if (pointers.size >= 2) {
      const pair = Array.from(pointers.values());
      const distance = distanceBetween(pair[0], pair[1]);
      if (lastPinchDistance > 0 && distance > 0) {
        zoomAt(zoom * (distance / lastPinchDistance),
          (pair[0].x + pair[1].x) / 2,
          (pair[0].y + pair[1].y) / 2);
      }
      lastPinchDistance = distance;
    } else if (zoom > 1) {
      offsetX += point.x - previous.x;
      offsetY += point.y - previous.y;
      clampOffsets();
      paintImage();
    }
  });

  const endPointer = event => {
    pointers.delete(event.pointerId);
    lastPinchDistance = 0;
  };
  viewport.addEventListener("pointerup", endPointer);
  viewport.addEventListener("pointercancel", endPointer);
  viewport.addEventListener("lostpointercapture", endPointer);
  overlay.querySelector("[data-preview-close]").addEventListener("click", () => {
    if (overlay.dataset.historyOpen === "true") history.back();
    else closeBankImagePreview();
  });
  overlay.addEventListener("click", event => {
    if (event.target === overlay) {
      if (overlay.dataset.historyOpen === "true") history.back();
      else closeBankImagePreview();
    }
  });
  window.addEventListener("popstate", () => {
    if (bankImagePreview?.style.display === "flex") closeBankImagePreview();
  });
  window.addEventListener("resize", resetZoom);
  image.addEventListener("load", resetZoom);
  overlay._resetZoom = resetZoom;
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
  const image = overlay.querySelector("[data-preview-image]");
  image.src = photo.imageData;
  overlay.style.display = "flex";
  overlay._resetZoom?.();
  if (overlay.dataset.historyOpen !== "true") {
    history.pushState({ bankImagePreview: true }, "");
    overlay.dataset.historyOpen = "true";
  }
  try {
    recordExamBankDownload(photo).catch(error => console.warn("Exam-bank download tracking failed:", error));
  } catch (error) {
    console.warn("Exam-bank download tracking failed:", error);
  }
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
  // Track each opened photo separately; the teacher awards the star only
  // after every currently published photo in the bank has been opened.
  const photoId = String(photo.id || "");
  if (!photoId) return;
  const downloadRef = doc(db, "examBankDownloads", user.uid + "__" + bankKey + "__" + photoId);
  const existing = await getDoc(downloadRef);
  if (existing.exists()) return;
  await setDoc(downloadRef, {
    studentUid: user.uid,
    bankKey,
    photoId,
    bankTitle: String(photo.title || "فرض أو اختبار").trim().slice(0, 120),
    trimester: photo.trimester || "term1",
    downloadedAt: serverTimestamp()
  });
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
  // Open a mobile-friendly full-screen viewer with zoom and scrolling.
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
