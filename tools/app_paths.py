"""Executable and launcher layout shared by desktop integration tests."""
import os
import sys

def electron_executable(root):
    base = os.path.join(root, "node_modules", "electron", "dist")
    if sys.platform == "darwin":
        return os.path.join(base, "Electron.app", "Contents", "MacOS", "Electron")
    return os.path.join(base, "electron.exe" if os.name == "nt" else "electron")

def launcher_path(root, exe, development):
    if development:
        return os.path.join(root, "electron", "main", "mcp", "launch.js")
    base = os.path.dirname(exe)
    resources = os.path.join(base, "..", "Resources") if sys.platform == "darwin" else os.path.join(base, "resources")
    return os.path.normpath(os.path.join(resources, "app.asar", "electron", "main", "mcp", "launch.js"))
