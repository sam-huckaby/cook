export function localToday(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function addDays(start: string, offset: number): string {
  const date = new Date(`${start}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function openPlans<T extends { kind: "planner" | "legacy"; startDate: string | null; endDate: string | null; id: string }>(plans: T[], today: string): T[] {
  return plans.filter((plan) => plan.kind === "planner" && plan.startDate && plan.endDate && plan.endDate >= today)
    .sort((a, b) => a.startDate!.localeCompare(b.startDate!) || a.id.localeCompare(b.id));
}
