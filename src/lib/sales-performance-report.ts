// Export a snapshot of the same authorized aggregates shown on the dashboard.
// Use Rs. rather than the rupee symbol because standard PDF fonts lack that glyph.
export type SalesReportMetrics = {
  received:number; catered:number; converted:number; bookings:number;
  sales:number; profit:number; missingSales:number; missingProfit:number; unlinked:number;
};
type ReportRow = SalesReportMetrics & { label:string };
export type SalesPerformanceReport = {
  name:string; from:string; to:string; lastSynced:string; generatedAt:string;
  summary:SalesReportMetrics; months:ReportRow[]; people:ReportRow[];
  monthToDate:SalesReportMetrics; priorMonthToDate:SalesReportMetrics;
  undated:number; leadCost:number; team:boolean;
};
const rs=(n:number)=>"Rs. "+Math.round(n).toLocaleString("en-IN");
const percent=(m:SalesReportMetrics)=>m.catered?(100*m.converted/m.catered).toFixed(1)+"%":"-";
const finance=(n:number,missing:number)=>missing?"Incomplete":rs(n);
const fmtTime=(s:string)=>new Date(s).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"});
const headers=["Period / salesperson","Received","Catered","Converted","Bookings","Conversion","Sales (INR)","Profit (INR)","Lead cost (INR)"];
function metricsRow(label:string,m:SalesReportMetrics,rate:number){
  return [label,String(m.received),String(m.catered),String(m.converted),String(m.bookings),percent(m),finance(m.sales,m.missingSales),finance(m.profit,m.missingProfit),rs(m.received*rate)];
}
export function salesPerformanceReportFilename(r:SalesPerformanceReport){
  const name=r.name.replace(/[^a-zA-Z0-9]+/g,"-").replace(/^-+|-+$/g,"")||"Salesperson";
  return `EaseMyOffice-Sales-${name}-${r.from}-to-${r.to}.pdf`;
}
export async function downloadSalesPerformanceReport(r:SalesPerformanceReport){
  const [{default:jsPDF},{default:autoTable}]=await Promise.all([import("jspdf"),import("jspdf-autotable")]);
  const doc=new jsPDF({orientation:"landscape",unit:"pt",format:"a4"});
  const width=doc.internal.pageSize.getWidth(), height=doc.internal.pageSize.getHeight(), margin=36;
  const ink:[number,number,number]=[24,39,42], muted:[number,number,number]=[92,108,113], green:[number,number,number]=[20,100,76];
  doc.setProperties({title:"EaseMyOffice Sales Performance",subject:r.name+" | "+r.from+" to "+r.to});
  doc.setFillColor(...green).rect(0,0,width,7,"F");
  doc.setFont("helvetica","bold").setFontSize(20).setTextColor(...ink).text("EaseMyOffice",margin,38);
  doc.setFontSize(17).text("Sales Performance Report",width-margin,38,{align:"right"});
  doc.setFont("helvetica","normal").setFontSize(10).setTextColor(...muted);
  const nameLines=doc.splitTextToSize(r.name,width-2*margin);
  doc.text(nameLines,margin,56);
  let y=56+nameLines.length*12;
  doc.text("Selected period: "+r.from+" to "+r.to+" (inclusive, IST)",margin,y);
  doc.text("Generated: "+fmtTime(r.generatedAt)+" IST",width-margin,y,{align:"right"});
  y+=14;
  doc.text("Source: VO Sales FY 26-27 + CRM leads | Sheet synced: "+fmtTime(r.lastSynced)+" IST",margin,y);
  y+=14;
  const a=r.summary;
  const summary=[
    ["Total sales",finance(a.sales,a.missingSales),"Total profit",finance(a.profit,a.missingProfit),"Lead cost",rs(a.received*r.leadCost)],
    ["Leads received",String(a.received),"Leads catered",String(a.catered),"Leads converted",String(a.converted)],
    ["Bookings",String(a.bookings),"Conversion rate",percent(a),"Profit per booking",a.missingProfit?"Incomplete":a.bookings?rs(a.profit/a.bookings):"-"],
  ];
  const bottom=()=> (doc as unknown as {lastAutoTable:{finalY:number}}).lastAutoTable.finalY;
  autoTable(doc,{startY:y,margin:{left:margin,right:margin,top:36,bottom:42},theme:"plain",styles:{fontSize:10,cellPadding:7,textColor:ink},alternateRowStyles:{fillColor:[242,248,245]},columnStyles:{0:{textColor:muted},1:{fontStyle:"bold"},2:{textColor:muted},3:{fontStyle:"bold"},4:{textColor:muted},5:{fontStyle:"bold"}},body:summary});
  y=bottom()+19;
  function section(title:string){
    if(y>height-95){doc.addPage();y=40;}
    doc.setFont("helvetica","bold").setFontSize(12).setTextColor(...ink).text(title,margin,y);
    y+=8;
  }
  const table=(head:string[],body:string[][])=>{
    autoTable(doc,{startY:y,margin:{left:margin,right:margin,top:36,bottom:42},theme:"striped",head:[head],body,showHead:"everyPage",rowPageBreak:"avoid",styles:{fontSize:8.5,cellPadding:5,textColor:ink,overflow:"linebreak"},headStyles:{fillColor:green,textColor:255},alternateRowStyles:{fillColor:[245,248,247]},columnStyles:Object.fromEntries(head.map((_,i)=>[i,{halign:i===0?"left":"right"}]))});
    y=bottom()+19;
  };
  section("Current month versus same dates last month");
  const delta=(value:number,prior:number,missing:boolean)=>missing?"Incomplete":prior<=0?(value===prior?"No change":"No prior baseline"):((value-prior)/prior*100).toFixed(1)+"%";
  const c=r.monthToDate,p=r.priorMonthToDate;
  table(["Metric","Current MTD","Previous MTD","Growth"],[
    ["Sales",finance(c.sales,c.missingSales),finance(p.sales,p.missingSales),delta(c.sales,p.sales,!!(c.missingSales||p.missingSales))],
    ["Profit",finance(c.profit,c.missingProfit),finance(p.profit,p.missingProfit),delta(c.profit,p.profit,!!(c.missingProfit||p.missingProfit))],
    ["Bookings",String(c.bookings),String(p.bookings),delta(c.bookings,p.bookings,false)],
  ]);
  section(r.months.length+"-month comparison (rolling history)");
  table(headers,r.months.map(m=>metricsRow(m.label,m,r.leadCost)));
  if(r.team&&r.people.length){section("Performance by salesperson - selected period");table(headers,r.people.map(m=>metricsRow(m.label,m,r.leadCost)));}
  section("Reporting notes");
  const notes=[
    "Sales = recorded amount after TDS. Lead cost is an estimate based on leads received, not deducted from booking profit.",
    "Conversion = distinct linked converted leads / distinct catered leads in the period; not a lead-cohort conversion rate.",
    a.unlinked+" selected-period booking(s) are not linked to CRM leads; those count toward bookings and financials, not conversions.",
    "Selected period: "+a.missingSales+" missing sales amount(s), "+a.missingProfit+" missing profit amount(s). "+r.undated+" undated booking(s) excluded from dated reports.",
    "Cancelled bookings excluded. Historical lead assignment may change on reassignment. Earlier months are full months; current month is MTD. History reflects available source records.",
    ...(r.team?["Combined totals include all fresh sheet bookings and CRM leads. Unique team leads are not necessarily the sum of individual activity counts."]:[]),
    ...(Date.parse(r.generatedAt)-Date.parse(r.lastSynced)>3600000?["Warning: booking sheet synchronization is more than one hour old."]:[]),
  ];
  doc.setFont("helvetica","normal").setFontSize(9).setTextColor(...muted);
  for(const note of notes){
    const lines=doc.splitTextToSize(note,width-2*margin);
    for(const line of lines){if(y>height-48){doc.addPage();y=40;}doc.text(line,margin,y);y+=12;}
    y+=3;
  }
  for(let page=1;page<=doc.getNumberOfPages();page++){
    doc.setPage(page);doc.setDrawColor(220,230,225).line(margin,height-31,width-margin,height-31);
    doc.setFont("helvetica","normal").setFontSize(8).setTextColor(...muted);
    doc.text("EaseMyOffice | Internal performance report",margin,height-18);
    doc.text(page+" / "+doc.getNumberOfPages(),width-margin,height-18,{align:"right"});
  }
  doc.save(salesPerformanceReportFilename(r));
}
