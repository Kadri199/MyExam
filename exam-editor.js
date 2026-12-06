import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore, doc, getDoc, setDoc, collection, getDocs } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { firebaseConfig } from "./firebase-config.js";
import { triggerKadriNotification } from "./push-trigger.js";

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
const $ = id => document.getElementById(id);
let quiz = null;
let tests = [];
let selectedTestId = "wazifa2";
let activeTestId = "wazifa2";
let saveTimer = null;
let saving = false;
let pendingSave = false;
let dirty = false;

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function status(message) { $("saveStatus").textContent = message; }
function toLocalDateTimeInput(timestamp) {
  const date = new Date(Number(timestamp));
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0,16);
}
function mathEditor(key) {
  return `<div style="margin:8px 0 15px;padding:10px;background:#f5f7fa;border-radius:8px;">
    <div style="font-size:13px;margin-bottom:7px;">أداة إدراج عبارة رياضية:</div>
    <math-field data-math-key="${key}" virtual-keyboard-mode="manual" style="display:block;width:100%;min-height:48px;padding:8px;border:1px solid #ccc;border-radius:6px;background:white;"></math-field>
    <button type="button" class="secondary" data-insert-math="${key}" style="margin-top:7px;">إدراج العبارة في النص</button>
  </div>`;
}
function renderTestManager() {
  $("testManager").innerHTML = `<div style="display:flex;flex-direction:column;gap:9px;margin:12px 0">
    ${tests.map(t=>`<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:9px;border:1px solid #dbeafe;border-radius:10px;background:#f8fbff;">
      <strong style="flex:1;min-width:150px;">${esc(t.title||"اختبار")} ${t.id===activeTestId?"<span style='color:#15803d;font-size:12px;'>— منشورة</span>":""}</strong>
      <button type="button" data-edit-test="${esc(t.id)}" class="primary" style="padding:8px 12px;">✏️ تعديل الاختبار</button>
      <button type="button" data-delete-test="${esc(t.id)}" title="إزالة من إعدادات الأستاذ فقط" aria-label="إزالة الاختبار" style="background:#fee2e2;color:#991b1b;border:1px solid #fecaca;border-radius:8px;padding:8px 10px;">🗑️</button>
    </div>`).join("")}
    <button id="addTestBtn" class="secondary" type="button">＋ إضافة اختبار</button>
  </div>
  <button id="publishTestBtn" class="primary" type="button">نشر الوظيفة المحددة للتلاميذ</button>`;
  document.querySelectorAll("[data-edit-test]").forEach(button => button.onclick = async () => {
    if (dirty && !await saveNow()) return;
    selectedTestId = button.dataset.editTest;
    try {
      await loadQuiz();
      renderTestManager();
      $("currentTestTitle").scrollIntoView({behavior:"smooth",block:"start"});
      status("يمكنك الآن تعديل عنوان الاختبار وأسئلته ومواعيده، وسيتم حفظ التغييرات تلقائياً.");
    } catch (error) {
      status("تعذر فتح الاختبار للتعديل: " + error.message);
    }
  });
  document.querySelectorAll("[data-delete-test]").forEach(button => button.onclick = () => removeTestFromSettings(button.dataset.deleteTest));
  $("addTestBtn").onclick = addTest;
  $("publishTestBtn").onclick = publishSelectedTest;
}
async function loadTests() {
  const legacy = await getDoc(doc(db,"settings","quiz"));
  const base = legacy.exists() ? legacy.data() : {
    title:"وظيفة 2",
    mcq:Array.from({length:16},(_,i)=>({q:`السؤال ${i+1}`,options:["الخيار الأول","الخيار الثاني","الخيار الثالث"],correct:0})),
    imageQuestions:[{q:"السؤال 17 — الحل الكامل"}]
  };
  const snap = await getDocs(collection(db,"examTests"));
  tests = snap.docs.map(d=>({id:d.id,...d.data()}));
  if (!tests.some(t=>t.id==="wazifa2")) {
    base.title = "وظيفة 2";
    base.startAt = base.startAt || Date.now();
    base.endAt = base.endAt || new Date("2026-11-24T23:59:00+01:00").getTime();
    await setDoc(doc(db,"examTests","wazifa2"),base);
    tests.push({id:"wazifa2",...base});
  }

// Wazifa 3 — Grade 1 Middle School. Created once; never overwrites teacher edits.
const wazifa3 = {
  title: "وظيفة 3 — السنة الأولى متوسط",
  startAt: Date.now(),
  endAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
  mcq: [
    {"q":"النقطتان \\(A\\) و\\(B\\) تنتميان إلى نفس المستقيم. نرمز إلى هذا المستقيم بـ:","options":["\\([AB]\\)","\\((AB)\\)","\\([AB)\\)"],"correct":1},
    {"q":"إذا كان طول القطعة \\(AB=8\\,cm\\)، وكان \\(M\\) منتصفها، فإن:","options":["\\(AM=8\\,cm\\)","\\(AM=16\\,cm\\)","\\(AM=4\\,cm\\)"],"correct":2},
    {"q":"إذا كان المستقيمان \\((d)\\) و\\((\\Delta)\\) متعامدين، فإن الزاوية بينهما تساوي:","options":["\\(45^\\circ\\)","\\(90^\\circ\\)","\\(180^\\circ\\)"],"correct":1},
    {"q":"إذا كان المستقيمان \\((d)\\) و\\((d')\\) متوازيين، فإنهما:","options":["يتقاطعان في نقطة","متعامدان","لا يتقاطعان"],"correct":2},
    {"q":"مثلث له ضلعان متساويان في الطول يسمى مثلثاً:","options":["متقايس الأضلاع","متساوي الساقين","قائم الزاوية فقط"],"correct":1},
    {"q":"مثلث إحدى زواياه قائمة يسمى مثلثاً:","options":["متساوي الساقين بالضرورة","متقايس الأضلاع","قائم الزاوية"],"correct":2},
    {"q":"رباعي أضلاعه الأربعة متساوية وزواياه قائمة هو:","options":["مستطيل فقط","مربع","معين غير مربع"],"correct":1},
    {"q":"رباعي أضلاعه الأربعة متساوية، وليس شرطاً أن تكون زواياه قائمة، هو:","options":["مستطيل","مثلث","معين"],"correct":2},
    {"q":"في الدائرة، النقطة \\(O\\) هي المركز. هل تنتمي \\(O\\) إلى الدائرة؟","options":["نعم، المركز نقطة من الدائرة","لا، المركز داخل الدائرة","نعم، لأنها طرف قطر"],"correct":1},
    {"q":"إذا كان قطر دائرة يساوي \\(10\\,cm\\)، فإن نصف قطرها يساوي:","options":["\\(10\\,cm\\)","\\(20\\,cm\\)","\\(5\\,cm\\)"],"correct":2},
    {"q":"احسب: \\(3.5+2.4\\).","options":["\\(5.9\\)","\\(5.8\\)","\\(6.1\\)"],"correct":0},
    {"q":"احسب: \\(0.7\\times6\\).","options":["\\(0.42\\)","\\(4.2\\)","\\(42\\)"],"correct":1},
    {"q":"اشترى أحمد كراساً بـ \\(45.5\\) دج وقلماً بـ \\(18.25\\) دج. كم دفع؟","options":["\\(63.75\\) دج","\\(64.25\\) دج","\\(62.75\\) دج"],"correct":0},
    {"q":"احسب: \\(2.4\\times3.5\\).","options":["\\(8.2\\)","\\(8.4\\)","\\(7.4\\)"],"correct":1},
    {"q":"اشترت أمينة \\(4\\) أمتار من شريط، ثمن المتر الواحد \\(12.5\\) دج. ما الثمن الكلي؟","options":["\\(16.5\\) دج","\\(40\\) دج","\\(50\\) دج"],"correct":2},
    {"q":"لدى بائع \\(2.5\\) كغ من التفاح، وأضاف إليها \\(1.75\\) كغ، ثم باع \\(3\\) أكياس وزن كل واحد منها \\(0.5\\) كغ. كم بقي لديه؟","options":["\\(2.75\\) كغ","\\(4.25\\) كغ","\\(1.75\\) كغ"],"correct":0}
  ],
  imageQuestions: [{ q: "يمثل الشكل ثلاثة رسومات هندسية. أجب عن الأسئلة الآتية: <br>1) ما طبيعة الرباعي \\(ABCD\\)؟ وما طبيعة المثلث \\(ABC\\)؟ <br>2) النقطة \\(M\\) منتصف القطعة \\([AB]\\). إذا كان \\(AB=6\\,cm\\)، احسب \\(AM\\) و\\(MB\\). <br>3) ما طبيعة الرباعي \\(EFGH\\)؟ اذكر خاصية واحدة تميّزه. <br>4) في الدائرة مركزها \\(O\\)، عيّن القطر والوتر ونصف القطر. هل تنتمي النقطة \\(O\\) إلى الدائرة؟ أرفق صورة واضحة لحلك.", imageUrl: "./wazifa3-geometry.svg" }]
};
const existingWazifa3 = tests.find(t => t.id === "wazifa3");
if (!existingWazifa3) {
  await setDoc(doc(db, "examTests", "wazifa3"), wazifa3);
  tests.push({ id: "wazifa3", ...wazifa3 });
} else if (Number(existingWazifa3.contentRevision || 0) < 2) {
  // Update only MCQs 11–16. Preserve MCQs 1–10 and the existing geometry prompt.
  const updatedWazifa3 = {
    ...existingWazifa3,
    mcq: [...(existingWazifa3.mcq || []).slice(0, 10), ...wazifa3.mcq.slice(10)],
    imageQuestions: (existingWazifa3.imageQuestions || wazifa3.imageQuestions).map((item, i) => ({
      ...item,
      imageUrl: wazifa3.imageQuestions[i]?.imageUrl || item.imageUrl
    })),
    contentRevision: 2
  };
  await setDoc(doc(db, "examTests", "wazifa3"), updatedWazifa3);
  Object.assign(existingWazifa3, updatedWazifa3);
}

// Wazifa 4 — Decimal arithmetic and geometry. Create once; preserve later teacher edits.
const wazifa4 = {
  title: "وظيفة 4 — السنة الأولى متوسط",
  startAt: Date.now(),
  endAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
  mcq: [
    {q:"لدينا الأعداد: \\(5.08\\)، \\(5.8\\)، \\(5.080\\). أي العبارات صحيحة؟",options:["\\(5.08>5.8\\)","\\(5.8=5.080\\)","\\(5.08=5.080\\)"],correct:2},
    {q:"رتّب الأعداد تصاعدياً: \\(3.7\\)، \\(3.07\\)، \\(3.17\\)، \\(3.701\\).",options:["\\(3.07<3.7<3.17<3.701\\)","\\(3.07<3.17<3.7<3.701\\)","\\(3.17<3.07<3.7<3.701\\)"],correct:1},
    {q:"الكتابة العشرية للكسر \\(\\frac{47}{100}\\) هي:",options:["\\(0.47\\)","\\(0.047\\)","\\(4.7\\)"],correct:0},
    {q:"احسب: \\(3.406\\times100\\).",options:["\\(34.06\\)","\\(3406\\)","\\(340.6\\)"],correct:2},
    {q:"احسب: \\(2.5\\times0.4\\).",options:["\\(1\\)","\\(10\\)","\\(0.1\\)"],correct:0},
    {q:"احسب: \\(15.6-(4.75+3.8)\\).",options:["\\(8.65\\)","\\(7.05\\)","\\(7.95\\)"],correct:1},
    {q:"نريد تقدير ناتج \\(19.8\\times5.1\\) ذهنياً. ما أقرب نتيجة؟",options:["\\(50\\)","\\(150\\)","\\(100\\)"],correct:2},
    {q:"اشترى تاجر 4 علب، ثمن الواحدة \\(125.5\\) دج، ثم باعها كلها بـ \\(600\\) دج. ما ربحه؟",options:["\\(102\\) دج","\\(98\\) دج","\\(502\\) دج"],correct:1},
    {q:"لإنشاء مستقيم عمودي على مستقيم معطى، نستعمل:",options:["الكوس","المسطرة فقط","المدور فقط"],correct:0},
    {q:"قطعة مستقيم \\([AB]\\) طولها \\(8.6\\) سم، و\\(M\\) منتصفها. ما طول \\(AM\\)؟",options:["\\(4.6\\) سم","\\(8.6\\) سم","\\(4.3\\) سم"],correct:2},
    {q:"مثلث أطوال أضلاعه \\(5\\) سم و\\(5\\) سم و\\(8\\) سم هو مثلث:",options:["متساوي الساقين","مختلف الأضلاع","متساوي الأضلاع"],correct:0},
    {q:"دائرة مركزها \\(O\\) ونصف قطرها \\(3.5\\) سم. إذا كانت \\(M\\) نقطة من الدائرة، فإن:",options:["\\(OM=7\\) سم","\\(OM=1.75\\) سم","\\(OM=3.5\\) سم"],correct:2},
    {q:"مستطيل طوله \\(7.5\\) سم وعرضه \\(2.5\\) سم. ما محيطه؟",options:["\\(10\\) سم","\\(20\\) سم","\\(18\\) سم"],correct:1},
    {q:"مستطيل طوله \\(6.4\\) سم وعرضه \\(2.5\\) سم. ما مساحته؟",options:["\\(16\\) سم²","\\(17.8\\) سم²","\\(8.9\\) سم²"],correct:0},
    {q:"أي وصف يميز المربع؟",options:["أضلاعه الأربعة متساوية فقط","له ضلعان طويلان وضلعان قصيران","أضلاعه الأربعة متساوية وزواياه الأربع قائمة"],correct:2},
    {q:"لإنشاء مستقيم موازٍ لمستقيم معطى ويمر بنقطة خارجه، الإجراء الأنسب هو:",options:["رسم مستقيم عمودي على المستقيم المعطى","استعمال الكوس مع المحافظة على اتجاه المستقيم المعطى أثناء الإنشاء","رسم دائرة بالمدور تمر بالنقطة"],correct:1}
  ],
  imageQuestions: [{
    q:"<div dir=\"rtl\" style=\"direction:rtl;text-align:right\"><strong>التمرين 17: وضعية إدماجية — البيع والشراء</strong><br>ذهب أحمد إلى السوق ومعه \\(1200\\) دج. اشترى \\(2.4\\) كغ من التفاح بسعر \\(185.50\\) دج للكيلوغرام، و\\(1.5\\) كغ من البرتقال بسعر \\(140.80\\) دج للكيلوغرام، و3 علب حليب بسعر \\(95.50\\) دج للعلبة. ثم قرر شراء كيسين من الخبز بسعر \\(75.25\\) دج للكيس الواحد.<br><br><strong>أجب عن الأسئلة الآتية:</strong><br>1. احسب ثمن التفاح.<br><br>2. احسب ثمن البرتقال.<br><br>3. احسب ثمن الحليب.<br><br>4. احسب المبلغ الإجمالي للمشتريات الثلاث الأولى.<br><br>5. احسب ما تبقى معه قبل شراء الخبز.<br><br>6. احسب ثمن كيسي الخبز، ثم المبلغ المتبقي بعد جميع المشتريات.<br><br>7. قارن المبلغ المتبقي بـ \\(100\\) دج، واحسب الفرق بينهما.<br><br>8. هل كان المبلغ الذي أحضره أحمد كافياً؟ علّل إجابتك بالحساب.<br><br>نظّم الحل واكتب العمليات والنتائج مع الوحدات.</div>"
  }]
};
const existingWazifa4 = tests.find(t => t.id === "wazifa4");
if (!existingWazifa4) {
  await setDoc(doc(db, "examTests", "wazifa4"), { ...wazifa4, contentRevision: 3 });
  tests.push({ id: "wazifa4", ...wazifa4, contentRevision: 3 });
} else if (Number(existingWazifa4.contentRevision || 0) < 3) {
  // Balance correct answers across A/B/C while preserving each question and its distractors.
  const balancedWazifa4 = {
    ...existingWazifa4,
    mcq: (existingWazifa4.mcq || []).map((item, index) => ({
      ...item,
      options: wazifa4.mcq[index]?.options || item.options,
      correct: wazifa4.mcq[index]?.correct ?? item.correct
    })),
    imageQuestions: (existingWazifa4.imageQuestions || wazifa4.imageQuestions).map((item, index) => ({
      ...item,
      q: wazifa4.imageQuestions[index]?.q || item.q
    })),
    contentRevision: 3
  };
  await setDoc(doc(db, "examTests", "wazifa4"), balancedWazifa4);
  Object.assign(existingWazifa4, balancedWazifa4);
}

  const metaRef = doc(db,"settings","exams");
  const metaSnap = await getDoc(metaRef);
  const meta = metaSnap.exists() ? metaSnap.data() : {};
  if (Array.isArray(meta.tests)) {
    const allowedIds = new Set(meta.tests.map(item => item.id));
    tests = tests.filter(test => allowedIds.has(test.id));
  }
  activeTestId = meta.activeTestId && tests.some(t=>t.id===meta.activeTestId) ? meta.activeTestId : (tests[0]?.id || "");
  if (!tests.length) throw new Error("لا توجد اختبارات في الإعدادات. أضف اختباراً جديداً للمتابعة.");
  await setDoc(metaRef,{activeTestId,tests:tests.map(t=>({id:t.id,title:t.title}))},{merge:true});
  selectedTestId = activeTestId;
  renderTestManager();
  await loadQuiz();
}
async function loadQuiz() {
  const snap = await getDoc(doc(db,"examTests",selectedTestId));
  if (!snap.exists()) throw new Error("الاختبار غير موجود");
  quiz = snap.data();
  if (!Array.isArray(quiz.mcq)) quiz.mcq = [];
  if (!Array.isArray(quiz.imageQuestions) || !quiz.imageQuestions.length) quiz.imageQuestions = [{q:"السؤال 17 — الحل الكامل"}];
  $("testTitle").value = quiz.title || "";
  $("testStartAt").value = toLocalDateTimeInput(quiz.startAt || Date.now());
  $("testEndAt").value = toLocalDateTimeInput(quiz.endAt || Date.now());
  $("currentTestTitle").textContent = "تحرير: " + (quiz.title || "اختبار");
  renderEditor();
  dirty = false;
  status("تم تحميل الاختبار. الحفظ التلقائي جاهز.");
}
function renderEditor() {
  let html = "";
  quiz.mcq.forEach((q,i) => {
    html += `<section class="panel editor-q"><h3>السؤال ${i+1} — اختيار من متعدد</h3>
      <label>نص السؤال<textarea rows="3" data-q="${i}" data-field="q" data-editor-key="q-${i}">${esc(q.q)}</textarea></label>
      ${mathEditor(`q-${i}`)}
      <div class="grid">${(q.options||[]).map((o,j)=>`<div><label>الخيار ${j+1}<textarea rows="2" data-q="${i}" data-option="${j}" data-editor-key="o-${i}-${j}">${esc(o)}</textarea></label>${mathEditor(`o-${i}-${j}`)}</div>`).join("")}</div>
      <label>الإجابة الصحيحة<select data-q="${i}" data-field="correct">${[0,1,2].map(n=>`<option value="${n}" ${Number(q.correct)===n?"selected":""}>الخيار ${n+1}</option>`).join("")}</select></label>
    </section>`;
  });
  quiz.imageQuestions.forEach((q,i) => {
    html += `<section class="panel editor-q"><h3>السؤال ${i+17} — إجابة بصورة</h3>
      <label>نص السؤال<textarea rows="4" data-imgq="${i}" data-editor-key="img-${i}">${esc(q.q)}</textarea></label>
      ${q.imageUrl ? `<img src="${esc(q.imageUrl)}" alt="رسم التمرين الهندسي" style="display:block;width:100%;max-width:760px;margin:12px auto;border:1px solid #dbe3ee;border-radius:10px;">` : ""}
      ${mathEditor(`img-${i}`)}
    </section>`;
  });
  $("editor").innerHTML = html;
  document.querySelectorAll("[data-insert-math]").forEach(button => button.onclick = () => {
    const key = button.dataset.insertMath;
    const formula = document.querySelector(`[data-math-key="${key}"]`);
    const target = document.querySelector(`[data-editor-key="${key}"]`);
    if (!formula || !target) return;
    const latex = formula.value.trim();
    if (!latex) { status("أدخل العبارة الرياضية أولاً."); return; }
    const expression = ` \\(${latex}\\) `;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    target.value = target.value.slice(0,start) + expression + target.value.slice(end);
    const cursor = start + expression.length;
    target.focus(); target.setSelectionRange(cursor,cursor);
    formula.value = "";
    scheduleAutosave();
  });
}
function collectEditorValues() {
  if (!quiz) return;
  quiz.title = $("testTitle").value.trim();
  document.querySelectorAll("[data-q][data-field]").forEach(el => {
    const i = Number(el.dataset.q);
    if (quiz.mcq[i]) quiz.mcq[i][el.dataset.field] = el.dataset.field==="correct" ? Number(el.value) : el.value;
  });
  document.querySelectorAll("[data-q][data-option]").forEach(el => {
    const q = quiz.mcq[Number(el.dataset.q)];
    if (q?.options) q.options[Number(el.dataset.option)] = el.value;
  });
  document.querySelectorAll("[data-imgq]").forEach(el => {
    const q = quiz.imageQuestions[Number(el.dataset.imgq)];
    if (q) q.q = el.value;
  });
  const startAt = Date.parse($("testStartAt").value);
  const endAt = Date.parse($("testEndAt").value);
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt) throw new Error("يرجى تحديد تاريخ بداية ونهاية صحيحين.");
  quiz.startAt = startAt;
  quiz.endAt = endAt;
}
function scheduleAutosave() {
  dirty = true;
  status("توجد تعديلات — جارٍ انتظار الحفظ التلقائي...");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveNow(), 1000);
}
async function saveNow() {
  if (!quiz) return false;
  clearTimeout(saveTimer);
  try {
    collectEditorValues();
    if (saving) { pendingSave = true; return true; }
    saving = true;
    status("جارٍ الحفظ تلقائياً...");
    await setDoc(doc(db,"examTests",selectedTestId),quiz);
    if (selectedTestId==="wazifa2") await setDoc(doc(db,"settings","quiz"),quiz);
    const idx = tests.findIndex(t=>t.id===selectedTestId);
    if (idx>=0) tests[idx] = {id:selectedTestId,...quiz};
    const metaSnap = await getDoc(doc(db,"settings","exams"));
    const meta = metaSnap.exists()?metaSnap.data():{};
    await setDoc(doc(db,"settings","exams"),{activeTestId:meta.activeTestId||activeTestId,tests:tests.map(t=>({id:t.id,title:t.title}))},{merge:true});
    dirty = false;
    status("✓ تم الحفظ " + new Date().toLocaleTimeString("ar-DZ"));
    renderTestManager();
    if (pendingSave) { pendingSave = false; saving = false; return await saveNow(); }
    saving = false;
    return true;
  } catch (error) {
    saving = false;
    status("تعذر الحفظ: " + error.message);
    return false;
  }
}
async function removeTestFromSettings(testId) {
  const item = tests.find(test => test.id === testId);
  if (!item) return;
  if (tests.length <= 1) {
    alert("يجب الاحتفاظ باختبار واحد على الأقل. أضف اختباراً آخر أولاً.");
    return;
  }
  const confirmed = confirm("هل تريد إزالة «" + (item.title || "الاختبار") + "» من إعدادات الأستاذ؟\n\nسيختفي من قائمة الوظائف المتاحة، لكن لن تُحذف إجابات التلاميذ أو الصور أو سجلات الترتيب، ولن يُحذف ملف الاختبار المخزّن.");
  if (!confirmed) return;
  if (dirty && !await saveNow()) return;
  tests = tests.filter(test => test.id !== testId);
  const nextActive = activeTestId === testId ? tests[0].id : activeTestId;
  selectedTestId = selectedTestId === testId ? nextActive : selectedTestId;
  activeTestId = nextActive;
  await setDoc(doc(db, "settings", "exams"), {
    activeTestId,
    tests: tests.map(test => ({ id: test.id, title: test.title }))
  }, { merge: true });
  renderTestManager();
  await loadQuiz();
  status("تمت إزالة الاختبار من إعدادات الأستاذ فقط. السجلات القديمة محفوظة.");
}

async function addTest() {
  if (dirty && !await saveNow()) return;
  const title = prompt("اكتب اسم الاختبار الجديد");
  if (!title?.trim()) return;
  const id = "test_" + Date.now();
  const item = {
    title:title.trim(),
    startAt:Date.now(),
    endAt:Date.now()+7*24*60*60*1000,
    mcq:Array.from({length:16},(_,i)=>({q:`السؤال ${i+1}`,options:["الخيار الأول","الخيار الثاني","الخيار الثالث"],correct:0})),
    imageQuestions:[{q:"السؤال 17 — الحل الكامل"}]
  };
  await setDoc(doc(db,"examTests",id),item);
  tests.push({id,...item});
  selectedTestId = id;
  const metaSnap = await getDoc(doc(db,"settings","exams"));
  const meta = metaSnap.exists()?metaSnap.data():{};
  await setDoc(doc(db,"settings","exams"),{activeTestId:meta.activeTestId||activeTestId,tests:tests.map(t=>({id:t.id,title:t.title}))},{merge:true});
  renderTestManager();
  await loadQuiz();
}
async function publishSelectedTest() {
  if (dirty && !await saveNow()) return;
  await setDoc(doc(db,"settings","exams"),{activeTestId:selectedTestId,tests:tests.map(t=>({id:t.id,title:t.title}))},{merge:true});
  activeTestId = selectedTestId;
  renderTestManager();
  status("تم نشر الوظيفة المحددة للتلاميذ.");
  try {
    await triggerKadriNotification("wazifa_published", { testId: selectedTestId });
    status("تم نشر الوظيفة وإطلاق إشعار التلاميذ.");
  } catch (pushError) {
    console.warn("Wazifa publication push trigger failed:", pushError);
    status("تم نشر الوظيفة، لكن تعذر تشغيل إشعار الهاتف: " + pushError.message);
  }
}
$("editor").addEventListener("input",scheduleAutosave);
$("editor").addEventListener("change",scheduleAutosave);
["testTitle","testStartAt","testEndAt"].forEach(id => {
  $(id).addEventListener("input",scheduleAutosave);
  $(id).addEventListener("change",scheduleAutosave);
});
$("saveQuizBtn").onclick = async () => {
  const ok = await saveNow();
  if (ok) status("✓ تم الحفظ النهائي بنجاح.");
};
onAuthStateChanged(auth, async user => {
  if (!user || user.isAnonymous || user.email !== "afterdark706@gmail.com") {
    $("editorLoginMessage").classList.remove("hidden");
    $("examEditorApp").classList.add("hidden");
    return;
  }
  $("editorLoginMessage").classList.add("hidden");
  $("examEditorApp").classList.remove("hidden");
  try { await loadTests(); }
  catch (error) { status("تعذر تحميل الاختبارات: " + error.message); }
});
window.addEventListener("beforeunload", event => {
  if (dirty) { event.preventDefault(); event.returnValue = ""; }
});
