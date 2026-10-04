"""Suite-wide defaults.

Auth is off: most tests are about valuation, screening and settlement, and
threading a signature through each would obscure what they check.
tests/test_auth.py turns it back on and is what covers authentication.

Persistence is off: tests must not inherit a previous run's rounds, nor leave
a state file behind for the next one.
"""

import os

os.environ.setdefault("ORACLE_AUTH", "0")
os.environ["ORACLE_STATE"] = ""
