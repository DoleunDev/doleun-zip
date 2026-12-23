import { Fragment, useMemo, useState } from 'react';
import type { ArchiveEntry, Gateway } from './contract';
import { archiveDisplayName, formatSize, listChildren, type FolderChild } from './folderView';

interface AppProps {
  gateway: Gateway;
}

export function App({ gateway }: AppProps) {
  const [archivePath, setArchivePath] = useState<string | null>(null);
  const [entries, setEntries] = useState<ArchiveEntry[]>([]);
  const [currentDir, setCurrentDir] = useState<string[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const archiveName = archivePath ? archiveDisplayName(archivePath) : null;
  const children = useMemo(
    () => (archivePath ? listChildren(entries, currentDir) : []),
    [archivePath, entries, currentDir],
  );

  async function handleOpen() {
    setError(null);
    setBusy(true);
    try {
      const picked = await gateway.pickArchive();
      if (picked === null) return;
      const listing = await gateway.listArchive(picked);
      setArchivePath(picked);
      setEntries(listing.entries);
      setCurrentDir([]);
      setSelectedPath(null);
    } catch (caught) {
      setArchivePath(null);
      setEntries([]);
      setCurrentDir([]);
      setSelectedPath(null);
      setError(caught instanceof Error ? caught.message : '파일을 열지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  function enterFolder(child: FolderChild) {
    setCurrentDir([...currentDir, child.name]);
    setSelectedPath(null);
  }

  function handleEntryClick(child: FolderChild) {
    setSelectedPath(child.path);
  }

  function handleEntryDoubleClick(child: FolderChild) {
    if (child.isDir) {
      enterFolder(child);
    } else {
      setSelectedPath(child.path);
    }
  }

  function handleEntryKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, child: FolderChild) {
    if (child.isDir && event.key === 'Enter') {
      event.preventDefault();
      enterFolder(child);
    }
  }

  function goToDir(depth: number) {
    setCurrentDir(currentDir.slice(0, depth));
    setSelectedPath(null);
  }

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">Doleun_Zip</span>
        {archivePath !== null && (
          <button type="button" className="topbar-action" onClick={handleOpen} disabled={busy}>
            다른 파일 열기
          </button>
        )}
      </header>
      <main className="main">
        {error !== null && (
          <div className="alert" role="alert">
            {error}
          </div>
        )}

        {archivePath === null ? (
          <section className="home-card" aria-label="시작">
            <h1>ZIP 압축 파일 열기</h1>
            <p>컴퓨터에서 ZIP 압축 파일을 골라 안에 든 항목을 확인하세요.</p>
            <button type="button" className="primary-button" onClick={handleOpen} disabled={busy}>
              {busy ? '여는 중…' : 'ZIP 열기'}
            </button>
          </section>
        ) : (
          <section aria-label="압축 파일 목록">
            <div className="archive-header">
              <h1>{archiveName}</h1>
              <span className="entry-count">{entries.length}개 항목</span>
            </div>

            <nav className="breadcrumb" aria-label="현재 경로">
              <button
                type="button"
                onClick={() => goToDir(0)}
                aria-current={currentDir.length === 0 ? 'page' : undefined}
              >
                {archiveName}
              </button>
              {currentDir.map((segment, index) => (
                <Fragment key={`${segment}-${index}`}>
                  <span className="breadcrumb-sep" aria-hidden="true">
                    ›
                  </span>
                  <button
                    type="button"
                    onClick={() => goToDir(index + 1)}
                    aria-current={index === currentDir.length - 1 ? 'page' : undefined}
                  >
                    {segment}
                  </button>
                </Fragment>
              ))}
            </nav>

            <div className="panel">
              {children.length === 0 ? (
                <div className="empty-state">이 폴더는 비어 있습니다.</div>
              ) : (
                <ul className="entry-list" aria-label="압축 파일 항목">
                  {children.map((child) => (
                    <li key={child.path}>
                      <button
                        type="button"
                        className="entry-row"
                        data-dir={child.isDir}
                        aria-label={child.name}
                        aria-selected={selectedPath === child.path}
                        onClick={() => handleEntryClick(child)}
                        onDoubleClick={() => handleEntryDoubleClick(child)}
                        onKeyDown={(event) => handleEntryKeyDown(event, child)}
                      >
                        <span className="entry-icon" aria-hidden="true">
                          {child.isDir ? '▸' : '·'}
                        </span>
                        <span className="entry-name">{child.name}</span>
                        {!child.isDir && <span className="entry-meta">{formatSize(child.size)}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
