// Scarica i dati da ClasseViva, li cifra con il codice di accesso e li scrive in data.enc.
// Credenziali e codice arrivano solo dai Secrets di GitHub (variabili d'ambiente), mai dal codice.
import {writeFileSync,readFileSync,existsSync} from "node:fs";
import {webcrypto as c} from "node:crypto";

const {CVV_USER,CVV_PASS,REG_CODE}=process.env;
if(!CVV_USER||!CVV_PASS||!REG_CODE){console.error("Mancano i Secrets CVV_USER, CVV_PASS o REG_CODE.");process.exit(1);}

const BASE="https://web.spaggiari.eu/rest/v1";
const H={"User-Agent":"CVVS/std/4.2.3 Android/12","Z-Dev-Apikey":"Tg1NWEwNGIgIC0K","Content-Type":"application/json"};

async function call(path,token,opt={}){
  const r=await fetch(BASE+path,{...opt,headers:{...H,...(token?{"Z-Auth-Token":token}:{})}});
  if(!r.ok)throw new Error(path.replace(/\d{5,}/,"…")+" → HTTP "+r.status);
  return r.json();
}
const pad=n=>String(n).padStart(2,"0");
const ymd=d=>d.getFullYear()+pad(d.getMonth()+1)+pad(d.getDate());
const iso=s=>String(s).slice(0,10);

// Nomi delle materie come li usa l'app
const MATERIE=[[/ITALIANA/,"Italiano"],[/^STORIA/,"Storia"],[/INGLESE/,"Inglese"],[/MATEMATICA/,"Matematica"],[/^INFORMATICA/,"Informatica"],[/SISTEMI E RETI/,"Sistemi e reti"],[/TECNOLOGIE E PROGETTAZIONE/,"TPI"],[/TELECOMUNICAZIONI/,"Telecomunicazioni"],[/SCIENZE MOTORIE/,"Scienze motorie"],[/EDUCAZIONE CIVICA/,"Educazione civica"]];
const materia=s=>{const u=String(s||"").toUpperCase();for(const[re,n]of MATERIE)if(re.test(u))return n;return u?u.charAt(0)+u.slice(1).toLowerCase():"Altro";};
const SALTA=/SOSTEGNO|ALTERNATIVA|RELIGIONE|SUPPLENZA/i;

function votoNum(g){
  if(typeof g.decimalValue==="number")return g.decimalValue;
  const m=String(g.displayValue||"").replace(",",".").match(/^(\d+(?:\.\d+)?)(½)?\s*([+-])?$/);
  if(!m)return null;let v=+m[1];if(m[2])v+=.5;if(m[3]==="+")v+=.25;if(m[3]==="-")v-=.25;return v;
}
const tipoVoto=s=>/orale/i.test(s)?"Orale":/pratic/i.test(s)?"Pratico":"Scritto";
const tipoAgenda=t=>/verific|compito in classe|test\b|prova|tema\b/i.test(t)?"Verifica":/interrog|oral/i.test(t)?"Interrogazione":"Compito";
const pulisci=s=>String(s||"").replace(/https?:\/\/\S+/g,"").replace(/\s+/g," ").trim();

async function main(){
  const login=await call("/auth/login",null,{method:"POST",body:JSON.stringify({ident:null,uid:CVV_USER,pass:CVV_PASS})});
  const token=login.token,id=String(login.ident||"").replace(/\D/g,"");
  if(!token||!id)throw new Error("Login non riuscito: controlla CVV_USER e CVV_PASS.");
  const oggi=new Date(),y=oggi.getMonth()>=8?oggi.getFullYear():oggi.getFullYear()-1;
  const inizio=new Date(y,8,1),fineAnno=new Date(y+1,5,30),fine=new Date(Math.min(fineAnno,new Date(oggi.getTime()+90*864e5)));

  const [g,l,a,ab,nt]=await Promise.all([
    call(`/students/${id}/grades`,token),
    call(`/students/${id}/lessons/${ymd(inizio)}/${ymd(oggi)}`,token),
    call(`/students/${id}/agenda/all/${ymd(inizio)}/${ymd(fine)}`,token),
    call(`/students/${id}/absences/details`,token),
    call(`/students/${id}/notes/all`,token).catch(()=>({}))
  ]);

  const voti=(g.grades||[]).filter(x=>!x.canceled&&String(x.color||"").toLowerCase()!=="blue").map(x=>{
    const v=votoNum(x);if(v==null)return null;
    return{id:"v"+x.evtId,materia:materia(x.subjectDesc),voto:v,label:String(x.displayValue).trim(),data:iso(x.evtDate),tipo:tipoVoto(x.componentDesc)};
  }).filter(Boolean);

  const seen=new Set(),lezioni=[];
  for(const x of (l.lessons||[])){
    if(SALTA.test(x.subjectDesc||""))continue;const arg=pulisci(x.lessonArg);if(!arg)continue;
    const k=iso(x.evtDate)+"|"+materia(x.subjectDesc)+"|"+arg;if(seen.has(k))continue;seen.add(k);
    lezioni.push({data:iso(x.evtDate),materia:materia(x.subjectDesc),argomento:arg});
  }
  // stesse ore della stessa materia nello stesso giorno: un'unica riga
  const lezUn=[];const byKey={};
  for(const x of lezioni){const k=x.data+"|"+x.materia;if(byKey[k]){if(!byKey[k].argomento.includes(x.argomento))byKey[k].argomento+=" · "+x.argomento;}else{byKey[k]=x;lezUn.push(x);}}

  const today=ymd(oggi);
  const agenda=(a.agenda||[]).map(x=>{
    const testo=pulisci(x.notes);if(!testo)return null;const d=iso(x.evtDatetimeBegin);
    return{id:"a"+x.evtId,data:d,materia:x.subjectDesc?materia(x.subjectDesc):"Altro",tipo:tipoAgenda(testo),testo,fatto:d.replace(/-/g,"")<today};
  }).filter(Boolean);

  const TIPI={ABA0:"Assenza",ABR0:"Ritardo",ABR1:"Ritardo",ABU0:"Uscita"};
  const assenze=(ab.events||[]).filter(x=>TIPI[x.evtCode]).map(x=>{
    const t=TIPI[x.evtCode];let det=t==="Assenza"?"1 giorno":x.evtCode==="ABR1"?"Ritardo breve":(t==="Ritardo"?"Entrata":"Uscita anticipata")+(x.evtHPos?" alla "+x.evtHPos+"ª ora":"");
    if(x.justifReasonDesc&&t!=="Assenza")det+=" · "+x.justifReasonDesc;
    return{id:"p"+x.evtId,tipo:t,data:iso(x.evtDate),dettaglio:det,giustificata:!!x.isJustified};
  });

  const note=[];
  for(const [k,arr] of Object.entries(nt||{})){if(!Array.isArray(arr))continue;
    const tipo=k==="NTCL"?"Nota disciplinare":k==="NTWN"?"Richiamo":k==="NTST"?"Sanzione":"Annotazione";
    for(const x of arr)note.push({id:"n"+(x.evtId||note.length),data:iso(x.evtDate),tipo,testo:pulisci(x.evtText)});}

  const dati={aggiornato:iso(oggi.toISOString()),voti,agenda,assenze,note,lezioni:lezUn};
  // se non è cambiato nulla (a parte la data) non riscrivo il file
  const firma=JSON.stringify({...dati,aggiornato:0});
  if(existsSync("aggiorna/.firma")&&readFileSync("aggiorna/.firma","utf8")===hash(firma)){console.log("Nessuna novità.");return;}
  writeFileSync("data.enc",JSON.stringify(await cifra(JSON.stringify(dati),REG_CODE)));
  writeFileSync("aggiorna/.firma",hash(firma));
  console.log(`Aggiornato: ${voti.length} voti, ${lezUn.length} lezioni, ${agenda.length} eventi in agenda, ${assenze.length} assenze/ritardi/uscite, ${note.length} note.`);
}
import {createHash} from "node:crypto";
function hash(s){return createHash("sha256").update(s).digest("hex");}
async function cifra(testo,code){
  const salt=c.getRandomValues(new Uint8Array(16)),iv=c.getRandomValues(new Uint8Array(12)),iter=210000;
  const km=await c.subtle.importKey("raw",new TextEncoder().encode(code.trim().toLowerCase()),"PBKDF2",false,["deriveKey"]);
  const key=await c.subtle.deriveKey({name:"PBKDF2",salt,iterations:iter,hash:"SHA-256"},km,{name:"AES-GCM",length:256},false,["encrypt"]);
  const ct=new Uint8Array(await c.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(testo)));
  const b=u=>Buffer.from(u).toString("base64");return{v:1,iter,salt:b(salt),iv:b(iv),ct:b(ct)};
}
main().catch(e=>{console.error("Errore:",e.message);process.exit(1);});
