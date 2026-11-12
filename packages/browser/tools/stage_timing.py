"""Opt-in, monotonic stage measurements on stdout (HYDRA_TIMINGS=1)."""
from contextlib import contextmanager
from functools import wraps
import json
import os
import time


@contextmanager
def stage(name, **details):
    if os.environ.get('HYDRA_TIMINGS') != '1':
        yield
        return
    started = time.monotonic()
    status = 'ok'
    try:
        yield
    except BaseException:
        status = 'failed'
        raise
    finally:
        print('HYDRA_TIMING ' + json.dumps({
            'stage': name, 'seconds': round(time.monotonic() - started, 6),
            'status': status, 'pid': os.getpid(), **details,
        }), flush=True)


def measured(name):
    def decorate(function):
        @wraps(function)
        def wrapped(*args, **kwargs):
            with stage(name):
                return function(*args, **kwargs)
        return wrapped
    return decorate
