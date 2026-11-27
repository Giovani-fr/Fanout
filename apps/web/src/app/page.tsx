import { LogoutButton } from "./logout-button";

export default function Home() {
  return (
    <main style={{ padding: 32 }}>
      <h1>Fanout</h1>
      <p>Publish one video to every platform.</p>
      <LogoutButton />
    </main>
  );
}
