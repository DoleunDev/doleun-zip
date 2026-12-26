export function LoadingCard() {
  return (
    <section className="status-card loading-card" role="status" aria-label="불러오는 중">
      <p className="progress-count">불러오는 중…</p>
      <div className="progress-bar loading-bar" role="progressbar" aria-label="불러오는 중">
        <span />
      </div>
    </section>
  );
}

export function BootLoading({ progressWindow = false }: { progressWindow?: boolean }) {
  if (progressWindow) {
    return (
      <div className="progress-window">
        <main className="progress-window-body">
          <LoadingCard />
        </main>
      </div>
    );
  }
  return (
    <div className="app">
      <main className="main boot-main">
        <LoadingCard />
      </main>
    </div>
  );
}
