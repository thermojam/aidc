export default function ShellIcon({name}: {name: "file" | "mic" | "edit" | "search" | "sun" | "moon" | "chat" | "image" | "clock" | "folder" | "settings" | "panel" | "more" | "close"}) {
    const paths = {
        chat: "M4 4h16v12H9l-5 4V4Z",
        image: "M4 4h16v16H4V4Zm0 12 5-5 4 4 2-2 5 5M16 8h.01",
        clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4v5l3 2",
        folder: "M3 6h7l2 2h9v12H3V6Z",
        file: "M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h4",
        mic: "M9 6a3 3 0 1 1 6 0v6a3 3 0 1 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v4",
        edit: "M13 4H5Q3 4 3 6v13q0 2 2 2h13q2 0 2-2v-8M17 4l3 3m-11 8 1-4L19 2l3 3-9 9z",
        search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
        moon: "M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11z",
        settings: "M10 2h4l.7 2.6 2 .9 2.6-1L22 8l-2 2.4v3.2l2 2.4-2.7 3.5-2.6-1-2 .9L14 22h-4l-.7-2.6-2-.9-2.6 1L2 16l2-2.4v-3.2L2 8l2.7-3.5 2.6 1 2-.9zM15.5 12a3.5 3.5 0 1 0-7 0 3.5 3.5 0 1 0 7 0",
        sun: "M12 3v3m0 12v3M3 12h3m12 0h3M6 6l2 2m8 8 2 2M6 18l2-2m8-8 2-2M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
        panel: "M3 4h18v16H3V4Zm6 0v16",
        more: "M5 12h1m5 0h1m5 0h1",
        close: "m6 6 12 12M6 18 18 6",
    };
    return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}
