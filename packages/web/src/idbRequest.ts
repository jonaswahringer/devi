export function done<R>(request: IDBRequest<R>): Promise<R> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Call `visit` for each record of the cursor, until it returns `false`. */
export function forEach<C extends IDBCursor>(
  cursorRequest: IDBRequest<C | null>,
  visit: (cursor: C) => boolean | void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    cursorRequest.onerror = () => reject(cursorRequest.error);
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor || visit(cursor) === false) return resolve();
      cursor.continue();
    };
  });
}
