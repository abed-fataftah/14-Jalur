/**
 * The list while it loads: the next game card and four pitch cards as grey
 * shapes. The pulse stops after 5 seconds (design.md, 2.2.2), and with
 * reduced motion the shapes stay still.
 */
export function GamesSkeleton() {
  const shape =
    "rounded-lg border border-hairline bg-surface-1 motion-safe:animate-[pulse_1.2s_linear_4]";

  return (
    <div aria-hidden="true" className="flex flex-col gap-6">
      <div className={`h-[182px] md:h-[306px] ${shape}`} />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className={`h-[136px] md:h-[360px] ${shape}`} />
        ))}
      </div>
    </div>
  );
}
