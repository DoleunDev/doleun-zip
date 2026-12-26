// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { createFakeGateway } from './fakeGateway';

describe('App with fake gateway', () => {
  it('opens a ZIP and enters a folder through the UI', async () => {
    const gateway = createFakeGateway({
      pick: 'C:\\Downloads\\sample.zip',
      archives: {
        'C:\\Downloads\\sample.zip': {
          entries: [
            { path: 'folder', isDir: true, size: 0 },
            { path: 'folder/note.txt', isDir: false, size: 5 },
          ],
        },
      },
    });
    render(<App gateway={gateway} />);

    fireEvent.click(await screen.findByRole('button', { name: '압축 파일 열기' }));

    expect(await screen.findByRole('heading', { name: 'sample.zip' })).toBeInTheDocument();
    const folder = await screen.findByRole('button', { name: 'folder' });
    fireEvent.doubleClick(folder);
    expect(await screen.findByRole('button', { name: 'note.txt' })).toBeInTheDocument();
    const list = screen.getByRole('list', { name: '압축 파일 항목' });
    expect(list).not.toHaveTextContent('folder');
  });
});
