import { Fragment, useEffect, useMemo, useState } from 'react';
import type { ArchiveEntry, Gateway } from './contract';
import { archiveDisplayName, formatSize } from './format';
import { listChildren, type FolderChild } from './folderView';
import { applyTheme, initialTheme, toggleTheme, type Theme } from './theme';

interface AppProps {
  gateway: Gateway;
}

interface ArchiveView {
  path: string;
  entries: ArchiveEntry[];
  currentDir: string[];
  selectedPath: string | null;
}

export function App({ gateway }: AppProps) {
  const [archive, setArchive] = useState<ArchiveView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [theme, setTheme] = useState<Theme>(() => initialTheme());

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const archiveName = archive ? archiveDisplayName(archive.path) : null;
  const children = useMemo(
    () => (archive ? listChildren(archive.entries, archive.currentDir) : []),
    [archive],
  );

  async function handleOpen() {
    setError(null);
    setBusy(true);
    try {
      const picked = await gateway.pickArchive();
      if (picked === null) return;
      const listing = await gateway.listArchive(picked);
      setArchive({ path: picked, entries: listing.entries, currentDir: [], selectedPath: null });
    } catch (caught) {
      setArchive(null);
      setError(caught instanceof Error ? caught.message : '파일을 열지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  function enterFolder(child: FolderChild) {
    if (!archive) return;
    setArchive({
      ...archive,
      currentDir: [...archive.currentDir, child.name],
      selectedPath: null,
    });
  }

  function handleEntryClick(child: FolderChild) {
    if (!archive) return;
    setArchive({ ...archive, selectedPath: child.path });
  }

  function handleEntryDoubleClick(child: FolderChild) {
    if (!archive) return;
    if (child.isDir) {
      enterFolder(child);
    } else {
      setArchive({ ...archive, selectedPath: child.path });
    }
  }

  function handleEntryKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, child: FolderChild) {
    if (child.isDir && event.key === 'Enter') {
      event.preventDefault();
      enterFolder(child);
    }
  }

  function goToDir(depth: number) {
    if (!archive) return;
    setArchive({
      ...archive,
      currentDir: archive.currentDir.slice(0, depth),
      selectedPath: null,
    });
  }

  function handleToggleTheme() {
    setTheme((current) => toggleTheme(current));
  }

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">Doleun_Zip</span>
        <div className="topbar-actions">
          <button
            type="button"
            className="topbar-action"
            onClick={handleToggleTheme}
            aria-label={theme === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환'}
          >
            {theme === 'dark' ? '라이트' : '다크'}
          </button>
          {archive !== null && (
            <button type="button" className="topbar-action" onClick={handleOpen} disabled={busy}>
              다른 파일 열기
            </button>
          )}
        </div>
      </header>
      <main className="main">
        {error !== null && (
          <div className="alert" role="alert">
            {error}
          </div>
        )}

        {archive === null ? (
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
              <span className="entry-count">{archive.entries.length}개 항목</span>
            </div>

            <nav className="breadcrumb" aria-label="현재 경로">
              <button
                type="button"
                onClick={() => goToDir(0)}
                aria-current={archive.currentDir.length === 0 ? 'page' : undefined}
              >
                {archiveName}
              </button>
              {archive.currentDir.map((segment, index) => (
                <Fragment key={`${segment}-${index}`}>
                  <span className="breadcrumb-sep" aria-hidden="true">
                    ›
                  </span>
                  <button
                    type="button"
                    onClick={() => goToDir(index + 1)}
                    aria-current={index === archive.currentDir.length - 1 ? 'page' : undefined}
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
                        aria-selected={archive.selectedPath === child.path}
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
