import { FiArrowRight, FiCheckCircle, FiCompass, FiFileText, FiShield, FiUser } from 'react-icons/fi'

const steps = [
  { title: 'Create an investor account', text: 'Verify your email and submit your investor profile for administrator review.', icon: FiUser },
  { title: 'Complete identity verification', text: 'When your profile is approved, continue through the server-authorized identity verification flow.', icon: FiShield },
  { title: 'Review subscription documents', text: 'Eligible investors can request subscription documents. A request is not an accepted investment or proof of funding.', icon: FiFileText },
  { title: 'Follow fund reporting', text: 'Review manager-selected portfolio information, approved NAV, your own fund units, and available disclosures.', icon: FiCheckCircle },
]

export default function HomeGuide() {
  return <section className="mt-10 md:mt-12" id="how-it-works" aria-labelledby="guide-title">
    <div className="mb-5"><span className="text-[9px] font-bold tracking-[1.45px] text-[#668473]">A SIMPLE START</span><h2 id="guide-title" className="my-2 text-2xl font-semibold tracking-tight text-[#203128]">How the investor portal works</h2><p className="max-w-xl text-xs leading-relaxed text-[#839087]">The proposed fund-of-funds model pools investor capital across manager-selected private-equity and private-credit funds. Investors do not select underlying funds or portfolio companies.</p></div>
    <div className="rounded-[14px] border border-[#e5ebe6] bg-white px-5 py-5 shadow-[0_8px_28px_rgba(32,59,42,0.04)] md:px-7">
      <div className="flex items-center gap-3"><span className="grid h-9 w-9 place-items-center rounded-[10px] bg-[#edf4ef] text-base text-[#5d8068]"><FiCompass /></span><div><strong className="block text-xs text-[#34443a]">From application to reporting</strong><small className="mt-1 block text-[10px] text-[#98a29b]">Fund records are subject to administrator review.</small></div></div>
      <ol className="mt-4 grid grid-cols-1 gap-x-7 md:grid-cols-2">{steps.map(({ title, text, icon: Icon }, index) => <li className="grid grid-cols-[31px_1fr_17px] items-start gap-3 border-b border-[#f0f2f0] px-1 py-4" key={title}><span className="grid h-[27px] w-[27px] place-items-center rounded-lg bg-[#f2f6f3] text-[9px] font-bold text-[#60816a]">0{index + 1}</span><div><strong className="text-[11px] text-[#35453b]">{title}</strong><p className="mt-1 text-[10px] leading-relaxed text-[#839087]">{text}</p></div><Icon className="mt-1.5 text-[13px] text-[#83a18b]"/></li>)}</ol>
      <p className="mt-4 flex items-center gap-2 text-[9px] leading-relaxed text-[#8a968e]"><FiArrowRight className="shrink-0 text-[#6d8b75]"/> This portal does not process payments, settle investments, or execute blockchain transactions.</p>
    </div>
    <aside className="mt-5 rounded-[14px] border border-[#e6d9bd] bg-[#fffaf0] p-5 md:p-6" aria-labelledby="risk-disclosure-title">
      <span className="text-[9px] font-bold tracking-[1.45px] text-[#9a7436]">IMPORTANT INFORMATION</span>
      <h3 id="risk-disclosure-title" className="mt-2 text-base font-semibold text-[#233b43]">Private-market investments involve substantial risk</h3>
      <p className="mt-2 max-w-4xl text-xs leading-relaxed text-[#6f766f]">Private equity and private credit may be illiquid, difficult to value, and subject to loss of some or all invested capital. Valuations may be manually prepared and are not real-time. Past or illustrative values are not a promise of future results. This portal is a workflow and reporting demonstration, not an offer, recommendation, or determination of eligibility. Refer to the applicable offering documents and obtain independent professional advice before making an investment decision.</p>
    </aside>
  </section>
}
