type Props = {
  title: string;
  value: string;
  detail: string;
};

export function StatusCard({ title, value, detail }: Props) {
  return (
    <section className="status-card">
      <p>{title}</p>
      <strong>{value}</strong>
      <span>{detail}</span>
    </section>
  );
}

