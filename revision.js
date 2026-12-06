import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore, doc, getDoc, writeBatch, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { firebaseConfig } from "./firebase-config.js";

const app=initializeApp(firebaseConfig);
const db=getFirestore(app);
const auth=getAuth(app);
const $=id=>document.getElementById(id);
const params=new URLSearchParams(location.search);
const revisionId=params.get("revisionId")||"";
let currentUser=null, profile=null, exercise1Image=null;

function waitForUser(){return new Promise((resolve,reject)=>{
 const timer=setTimeout(()=>reject(new Error("انتهت مهلة التحقق من تسجيل الدخول. سجّل الدخول مجدداً.")),15000);
 const unsubscribe=onAuthStateChanged(auth,user=>{clearTimeout(timer);unsubscribe();if(!user)reject(new Error("انتهت جلسة الدخول. ارجع إلى الصفحة الرئيسية وسجّل الدخول مجدداً."));else resolve(user);});
});}
function compressImage(file){
 return new Promise((resolve,reject)=>{
  if(!file||!file.type.startsWith("image/"))return reject(new Error("الملف المختار ليس صورة."));
  const reader=new FileReader();
  reader.onerror=()=>reject(new Error("تعذرت قراءة الصورة."));
  reader.onload=()=>{
   const image=new Image();
   image.onerror=()=>reject(new Error("تعذر فتح الصورة."));
   image.onload=()=>{
    const maxSide=1200,scale=Math.min(1,maxSide/Math.max(image.width,image.height));
    const canvas=document.createElement("canvas");canvas.width=Math.round(image.width*scale);canvas.height=Math.round(image.height*scale);
    const ctx=canvas.getContext("2d");ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
    let quality=.65;
    const make=()=>canvas.toBlob(blob=>{
      if(!blob)return reject(new Error("تعذر ضغط الصورة."));
      if(blob.size<=500*1024){const fr=new FileReader();fr.onload=()=>resolve(fr.result);fr.onerror=()=>reject(new Error("تعذرت قراءة الصورة المضغوطة."));fr.readAsDataURL(blob);return;}
      quality-=.08;if(quality<.25)return reject(new Error("الصورة كبيرة جداً. اختر صورة أصغر."));
      make();
    },"image/jpeg",quality);
    make();
   };
   image.src=reader.result;
  };
  reader.readAsDataURL(file);
 });
}
async function loadRevision(){
 if(!revisionId)throw new Error("رابط المراجعة غير صحيح.");
 currentUser=await waitForUser();
 const profileSnap=await getDoc(doc(db,"studentProfiles",currentUser.uid));
 if(!profileSnap.exists())throw new Error("لم يتم العثور على ملفك الشخصي.");
 profile=profileSnap.data();
 let title="مراجعة الاختبار", exercises=[];
 const revisionSnap=revisionId==="revision-legacy"?null:await getDoc(doc(db,"examRevisions",revisionId));
 if(revisionSnap && revisionSnap.exists()){
  if(revisionSnap.data().published===false)throw new Error("المراجعة غير منشورة حالياً.");
  title=revisionSnap.data().title||title;
  const docs=await Promise.all([1,2].map(n=>getDoc(doc(db,"examRevisions",revisionId,"exercises","exercise"+n))));
  exercises=docs.map(d=>d.exists()?d.data().imageData:"");
 }else{
  const snap=await getDoc(doc(db,"settings","examRevision"));
  if(!snap.exists())throw new Error("المراجعة غير موجودة.");
  const data=snap.data();
  const items=Array.isArray(data.revisions)?data.revisions:[{id:"revision-legacy",title:data.title,exercises:data.exercises,published:data.published}];
  const item=items.find(x=>x.id===revisionId);
  if(!item||item.published===false||!Array.isArray(item.exercises))throw new Error("المراجعة غير منشورة حالياً.");
  title=item.title||title;exercises=item.exercises;
 }
 if(exercises.length!==2||!exercises[0]||!exercises[1])throw new Error("صور التمارين غير مكتملة.");
 const submissionId=currentUser.uid+"__"+revisionId;
 const submission=await getDoc(doc(db,"examRevisionSubmissions",submissionId));
 if(submission.exists()&&submission.data().status==="submitted")throw new Error("لقد أرسلت هذه المراجعة من قبل.");
 $("revisionTitle").textContent=title;
 $("exerciseImage1").src=exercises[0];$("exerciseImage2").src=exercises[1];
 $("loading").classList.add("hidden");$("exercise1").classList.remove("hidden");
}
$("nextBtn").onclick=async()=>{
 const button=$("nextBtn"),status=$("status"),file=$("answerFile1").files[0];
 if(!file){status.textContent="أرفق صورة حل التمرين الأول أولاً.";return;}
 button.disabled=true;status.textContent="جارٍ تجهيز صورة التمرين الأول...";
 try{exercise1Image=await compressImage(file);$("exercise1").classList.add("hidden");$("exercise2").classList.remove("hidden");status.textContent="تم تجهيز الحل الأول. أرفق حل التمرين الثاني.";}
 catch(e){status.textContent="تعذر تجهيز الصورة: "+e.message;}finally{button.disabled=false;}
};
$("backBtn").onclick=()=>{$("exercise2").classList.add("hidden");$("exercise1").classList.remove("hidden");};
$("submitBtn").onclick=async()=>{
 const button=$("submitBtn"),status=$("status"),file=$("answerFile2").files[0];
 if(!exercise1Image){status.textContent="ارجع إلى التمرين الأول واضغط «التالي» أولاً.";return;}
 if(!file){status.textContent="أرفق صورة حل التمرين الثاني أولاً.";return;}
 button.disabled=true;status.textContent="جارٍ تجهيز الحل الثاني وإرسال الحلين معاً...";
 try{
  const image2=await compressImage(file),submissionId=currentUser.uid+"__"+revisionId,batch=writeBatch(db);
  batch.set(doc(db,"examRevisionSubmissions",submissionId),{studentUid:currentUser.uid,revisionId,name:profile.name||"",studentClass:profile.studentClass||"",status:"submitted",updatedAt:serverTimestamp()},{merge:true});
  batch.set(doc(db,"examRevisionSubmissions",submissionId,"answers","exercise1"),{studentUid:currentUser.uid,revisionId,exerciseNumber:1,imageData:exercise1Image,submittedAt:serverTimestamp()});
  batch.set(doc(db,"examRevisionSubmissions",submissionId,"answers","exercise2"),{studentUid:currentUser.uid,revisionId,exerciseNumber:2,imageData:image2,submittedAt:serverTimestamp()});
  await batch.commit();status.textContent="تم إرسال حلّي التمرينين بنجاح إلى الأستاذ.";
  $("exercise2").classList.add("hidden");$("exitBtn").textContent="العودة إلى ملفي";$("exitBtn").onclick=()=>location.replace("./index.html");
 }catch(e){console.error("Revision submission error:",e);status.textContent="تعذر إرسال الحلين: "+(e.message||"حاول مجدداً.");button.disabled=false;}
};
$("exitBtn").onclick=()=>location.replace("./index.html");
loadRevision().catch(e=>{console.error("Revision page error:",e);$("loading").textContent=e.message||"تعذر تحميل المراجعة.";});
