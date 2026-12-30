// Recordings stay in this browser (IndexedDB). Nothing is uploaded.
let opened;
const wait = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

function database() {
    opened ??= new Promise((resolve, reject) => {
        const request = indexedDB.open('rimline-tr', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('takes', { keyPath: 'id', autoIncrement: true });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => { opened = null; reject(request.error); };
    });
    return opened;
}
const store = async mode => (await database()).transaction('takes', mode).objectStore('takes');

export const listTakes = async () => (await wait((await store('readonly')).getAll())).reverse();
export const saveTake = async take => wait((await store('readwrite')).put(take));
export const deleteTake = async id => wait((await store('readwrite')).delete(id));
