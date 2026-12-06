export function Prose({ title, lede, children }: { title: string; lede?: string; children: React.ReactNode }) {
  return (
    <article className="mx-auto max-w-[760px] px-4 py-14 sm:px-6">
      <h1 className="text-[36px] font-semibold leading-tight tracking-[-0.02em]">{title}</h1>
      {lede ? <p className="mt-4 text-[17px] leading-relaxed text-text-2">{lede}</p> : null}
      <div className="mt-8 flex flex-col gap-5 text-[15px] leading-relaxed text-text-2 [&_h2]:mt-6 [&_h2]:text-[20px] [&_h2]:font-semibold [&_h2]:text-text [&_li]:ml-5 [&_li]:list-disc [&_strong]:text-text">{children}</div>
    </article>
  );
}
