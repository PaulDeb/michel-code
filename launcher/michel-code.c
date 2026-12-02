/*
 * "Michel Code.exe" — double-click launcher for Michel Code (Windows).
 *
 * It contains no app code: it only runs  node desktop\launch.mjs  next to it,
 * without a console window. launch.mjs is versioned with the repo and installs,
 * builds and starts the current code, so this .exe never needs rebuilding.
 *
 * Build (from Linux): ./build.sh   (mingw-w64)
 */
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#include <windows.h>
#include <wchar.h>

static void error_box(const wchar_t *msg) {
    MessageBoxW(NULL, msg, L"Michel Code", MB_OK | MB_ICONERROR);
}

static BOOL file_exists(const wchar_t *p) {
    DWORD a = GetFileAttributesW(p);
    return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

int WINAPI wWinMain(HINSTANCE h, HINSTANCE prev, PWSTR args, int show) {
    (void)h; (void)prev; (void)show;
    wchar_t dir[MAX_PATH];
    if (!GetModuleFileNameW(NULL, dir, MAX_PATH)) return 1;
    wchar_t *slash = wcsrchr(dir, L'\\');
    if (slash) *slash = 0;

    /* The .exe lives at the repo root (or inside desktop\). */
    wchar_t script[MAX_PATH * 2];
    swprintf(script, MAX_PATH * 2, L"%ls\\desktop\\launch.mjs", dir);
    if (!file_exists(script)) swprintf(script, MAX_PATH * 2, L"%ls\\launch.mjs", dir);
    if (!file_exists(script)) {
        error_box(L"desktop\\launch.mjs est introuvable.\n\n"
                  L"Laisse « Michel Code.exe » à la racine du dossier michel-code.\n"
                  L"Pour le bureau ou le menu Démarrer, crée plutôt un raccourci "
                  L"(clic droit > Envoyer vers > Bureau).");
        return 1;
    }

    /* node "<script>" [arguments passed to the .exe, e.g. a folder to open] */
    wchar_t cmd[MAX_PATH * 4];
    swprintf(cmd, MAX_PATH * 4, L"node \"%ls\" %ls", script, args ? args : L"");

    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof si);
    si.cb = sizeof si;
    ZeroMemory(&pi, sizeof pi);
    if (!CreateProcessW(NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, dir, &si, &pi)) {
        error_box(L"Node.js est introuvable.\n\n"
                  L"Michel Code a besoin de Node.js 20 ou plus dans le PATH "
                  L"(https://nodejs.org). Installe-le, puis relance Michel Code.");
        return 1;
    }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return 0;
}
