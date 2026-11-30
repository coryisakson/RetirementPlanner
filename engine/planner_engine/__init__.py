"""Pure projection and tax engine. No I/O, no DB, no web framework imports."""

__version__ = "0.0.3"


def engine_version() -> str:
    """Return the engine version string (stored alongside results)."""
    return __version__
