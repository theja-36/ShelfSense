/** A settings block: what it is on the left, the controls on the right. */
export function SettingsSection({ title, description, children, id }: { title: string; description?: React.ReactNode; children: React.ReactNode; id?: string }) {
  return (
    <section id={id} className="surface grid gap-5 p-6 md:grid-cols-[240px_1fr] md:gap-8">
      <div>
        <h2 className="text-[16px] font-medium">{title}</h2>
        {description && <div className="mt-1.5 text-[13px] leading-5 text-muted-foreground">{description}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
