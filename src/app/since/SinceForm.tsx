"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";

export function SinceForm({
  initialDate,
  minDate,
  maxDate,
}: {
  initialDate?: string;
  minDate: string;
  maxDate: string;
}) {
  const router = useRouter();
  const [date, setDate] = useState(initialDate ?? "");

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("date") ?? date);
    if (!value) return;
    router.push(`/since/${value}`);
  }

  return (
    <form className="since-form" onSubmit={onSubmit}>
      <label>
        Date
        <input
          type="date"
          name="date"
          value={date}
          min={minDate}
          max={maxDate}
          onChange={(event) => setDate(event.target.value)}
          required
        />
      </label>
      <button type="submit">Show</button>
    </form>
  );
}
