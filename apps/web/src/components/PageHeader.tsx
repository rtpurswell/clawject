import type { ReactNode } from "react";

type PageHeaderStat = {
  label: string;
  value: string | number;
  tone?: "default" | "accent";
};

type Props = {
  eyebrow: string;
  title: string;
  stats?: PageHeaderStat[];
  action?: ReactNode;
};

export function PageHeader({ eyebrow, title, stats = [], action }: Props) {
  return (
    <section className="page-header">
      <div className="page-header-row">
        <div className="flex min-w-0 flex-1 items-center gap-6">
          <div>
            <p className="eyebrow">{eyebrow}</p>
            <h1>{title}</h1>
          </div>
        </div>
        {(stats.length || action) ? (
          <div className="page-header-actions">
            {stats.length ? (
              <div className="page-header-badges">
                {stats.map((stat) => (
                  <div
                    key={stat.label}
                    className={`page-header-badge ${stat.tone === "accent" ? "page-header-badge-accent" : ""}`}
                  >
                    <span>{stat.value}</span>
                    <span>{stat.label}</span>
                  </div>
                ))}
              </div>
            ) : null}
            {action}
          </div>
        ) : null}
      </div>
    </section>
  );
}
