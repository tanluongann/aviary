#!/usr/bin/env python3
"""The older name of Aviary's messaging client: the client is `aviary.py`, beside this file.

Kept so that an existing caller works unchanged — the nightly info-exchange relay runs this name, and
a script may import a helper from it. New work uses `aviary.py`.
"""
import importlib.util
import os

_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "aviary.py")


def _client():
    spec = importlib.util.spec_from_file_location("aviary_client", _PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# Imported, this module offers the client's helpers under the old name.
_client = _client()
globals().update({name: value for name, value in _client.__dict__.items() if not name.startswith("__")})

if __name__ == "__main__":
    main()
