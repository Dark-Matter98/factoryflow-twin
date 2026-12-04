import { useState } from "react";
import { useStore } from "../app/state";
import { Section } from "../components/common";
import { fetchReport } from "../services/api";

function download(name: string, text: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export default function Report() {
  const s = useStore();
  const [md, setMd] = useState<string>("");
  const [err, setErr] = useState<string | null>(null);
  const ready = s.baseline && s.diagnosis.job?.status === "done" && s.comparison.job?.status === "done" && s.analysis.job?.status === "done";
  const make = async () => {
    setErr(null);
    try {
      const text = await fetchReport({
        ...(s.isDemo ? { project_name: "demo" } : { project: s.project! }),
        run_id: s.baseline!.run_id, diagnosis_job: s.diagnosis.job!.job_id, comparison_job: s.comparison.job!.job_id,
        analysis_job: s.analysis.job!.job_id,
      });
      setMd(text);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const results = () => JSON.stringify({
    provenance: "SYNTHETIC demonstration case; simulated results", project: s.project, baseline_run: s.baseline?.run_id,
    diagnosis: s.diagnosis.job?.result, comparison: s.comparison.job?.result, analysis: s.analysis.job?.result,
  }, null, 1);
  return (
    <div className="page">
      <Section title="Engineering report" aside={
        <span className="btns">
          <button className="primary" onClick={make} disabled={!ready}>Generate report</button>
          <button onClick={() => download("factoryflow_report.md", md, "text/markdown")} disabled={!md}>Download Markdown</button>
          <button onClick={() => window.print()} disabled={!md}>Print / save as PDF</button>
          <button onClick={() => download("factoryflow_results.json", results(), "application/json")} disabled={!ready}>Export results JSON</button>
          <button onClick={() => s.comparison.job && window.open(`/api/reports/comparison/${s.comparison.job.job_id}.csv`)} disabled={!ready}>Comparison CSV</button>
        </span>}>
        {!ready && <p className="muted">The report needs the baseline run, diagnosis, comparison and decision analysis to finish.</p>}
        {err && <p role="alert" className="error">{err}</p>}
        <p className="muted small">PDF: use the browser's print dialog (Markdown + browser print, as documented). Every number in the report comes from the stored results of this session.</p>
        {md && <article className="report" aria-label="report markdown">
          {md.split(/(^!\[[^\]\n]+\]\(data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+\)$)/m).map((part, i) => {
            const chart = /^!\[([^\]\n]+)\]\((data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+)\)$/.exec(part);
            return chart
              ? <img className="report-chart" key={i} src={chart[2]} alt={chart[1]} />
              : <pre key={i}>{part}</pre>;
          })}
        </article>}
      </Section>
    </div>
  );
}
