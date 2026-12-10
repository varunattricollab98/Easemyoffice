import { createClient } from "https://esm.sh/@supabase/supabase-js@2.105.4";
const json = (body: unknown, status=200) => new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
async function equal(a:string,b:string) {
  const enc=new TextEncoder();
  const [x,y]=await Promise.all([crypto.subtle.digest("SHA-256",enc.encode(a)),crypto.subtle.digest("SHA-256",enc.encode(b))]);
  const aa=new Uint8Array(x),bb=new Uint8Array(y);let diff=0;for(let i=0;i<aa.length;i++) diff|=aa[i]^bb[i];return diff===0;
}
Deno.serve(async req => {
  if(req.method!=="POST")return json({ok:false},405);
  const expected=Deno.env.get("FRESH_SALES_SYNC_TOKEN")??"";
  if(!expected) {
    console.warn("Fresh sales sync: server secret not set");
    return json({ok:false,code:"SYNC_SECRET_NOT_SET"},503);
  }
  if(expected.length<32) {
    console.warn("Fresh sales sync: server secret too short");
    return json({ok:false,code:"SYNC_SECRET_TOO_SHORT"},503);
  }
  const supplied = req.headers.get("x-sync-token") ?? "";
  if(!supplied) {
    console.warn("Fresh sales sync: token header absent");
    return json({ok:false,code:"SYNC_HEADER_MISSING"},401);
  }
  if(!await equal(supplied,expected)) {
    console.warn("Fresh sales sync: token mismatch");
    return json({ok:false,code:"SYNC_TOKEN_MISMATCH"},401);
  }
  try {
    const raw=await req.text();
    if(raw.length>4000000)return json({ok:false},413);
    const body=JSON.parse(raw);
    if(!Array.isArray(body.rows)||body.rows.length<1||body.rows.length>10000)return json({ok:false},400);
    const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false}});
    const {data,error}=await db.rpc("sync_fresh_sales_sheet",{p_rows:body.rows});
    if(error){console.error("Fresh sales import failed",error.code);return json({ok:false},422);}
    return json({ok:true,summary:data});
  } catch {return json({ok:false},400);}
});
