// Recordings and sound profiles stay in this browser (IndexedDB). Nothing is uploaded.
const wait = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

// Each kind has a database of its own, so a new kind never has to wait for an older app window to close.
function collection(database, name) {
    let opened = null;
    const open = () => opened ??= new Promise((resolve, reject) => {
        const request = indexedDB.open(database, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(name, { keyPath: 'id', autoIncrement: true });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => { opened = null; reject(request.error); };
    });
    const store = async mode => (await open()).transaction(name, mode).objectStore(name);
    return { list: async () => (await wait((await store('readonly')).getAll())).reverse(), save: async item => wait((await store('readwrite')).put(item)), remove: async id => wait((await store('readwrite')).delete(id)) };
}

export const { list: listTakes, save: saveTake, remove: deleteTake } = collection('rimline-tr', 'takes');
export const { list: listProfiles, save: saveProfile, remove: deleteProfile } = collection('rimline-tr-profiles', 'profiles');
