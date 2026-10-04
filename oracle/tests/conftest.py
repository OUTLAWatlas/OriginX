"""Auth is off by default across the suite.

Most tests are about valuation, screening and settlement, not about who signed
what, and threading a signature through every one of them would obscure what
each is actually checking. tests/test_auth.py turns it back on and is the file
that covers authentication.
"""

import os

os.environ.setdefault("ORACLE_AUTH", "0")
