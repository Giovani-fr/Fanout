"use client";

import { useState } from "react";

export function DisconnectButton({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-danger-outline btn-sm"
      disabled={busy}
      onClick={async () => {
        if (!window.confirm("Disconnect this account?")) return;
        setBusy(true);
        await fetch(`/api/accounts/${id}`, { method: "DELETE" });
        window.location.reload();
      }}
    >
      {busy ? "Disconnecting..." : "Disconnect"}
    </button>
  );
}
