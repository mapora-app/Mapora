/**
 * "Save a copy" of an attachment - the only thing the app does with one. Its
 * bytes are written where the user chooses, as opaque bytes, and are never
 * opened or shown here: a stranger's `report.html` rendered inside the app
 * would run with the app's access to your maps (ADR-0020).
 */

/** The File System Access save dialog, where the browser has one. */
interface SaveDialog {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<{
    createWritable(): Promise<{
      write(data: Blob): Promise<void>;
      close(): Promise<void>;
    }>;
  }>;
}

/** Save `bytes` as `name`, wherever the user says. Cancelling is not an error. */
export async function saveCopy(name: string, bytes: Uint8Array): Promise<void> {
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], {
    type: 'application/octet-stream',
  });
  const dialog = (window as unknown as SaveDialog).showSaveFilePicker;
  if (dialog !== undefined) {
    let handle;
    try {
      handle = await dialog.call(window, { suggestedName: name });
    } catch (error) {
      if ((error as { name?: unknown }).name === 'AbortError') return;
      throw error;
    }
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return;
  }
  // No dialog: a download, which a browser never opens by itself.
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
