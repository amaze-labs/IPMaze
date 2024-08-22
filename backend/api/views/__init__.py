import os
import importlib

globals = globals()

for file in os.listdir(os.path.dirname(__file__)):
    if file not in ['__init__.py', '__pycache__']:
        mod_name = file[:-3]   # strip .py at the end
        globals[mod_name] = importlib.import_module('.{}'.format(mod_name), package=__name__)