"""Poll configured observers and write a single batch to PostgreSQL."""
import os
import re
import backend
import base64
import concurrent.futures
import gzip
import json
import logging
from pathlib import Path
import statistics
import subprocess
import time


SSH = ['ssh','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
       '-o','ConnectTimeout=7','-o','ClearAllForwardings=yes']


def read_observer(target):
    proc = subprocess.run(SSH+[target['host'],'cubenet-probe'], check=True,
                          stdin=subprocess.DEVNULL, capture_output=True, timeout=32)
    result = json.loads(gzip.decompress(base64.b64decode(proc.stdout.strip(),validate=True)))
    if not result['own'].startswith(target['id']) or abs(time.time()-result['ts'])>120:
        raise ValueError('identity or clock mismatch')
    return result


def combine(reports, targets):
    KNOWN = {t['id']:dict(id=t['id'],alias=k,region=t.get('region',''),role=t.get('role',''))
             for k,t in targets.items()}
    edges={}
    ids={}
    def node(full):
        short=full[:16]
        if ids.setdefault(short,full)!=full:
            raise ValueError('identity collision')
        return short
    def edge(a,b):
        pair=tuple(sorted((a,b)))
        return edges.setdefault(pair,{'a':pair[0],'b':pair[1],'route':[],'session':[],'readings':[]})
    for obs,report in sorted(reports.items()):
        own=node(report['own'])
        keys=[node(full) for full in report['ids']]
        for i,j in report['routes']:
            edge(keys[i],keys[j])['route'].append(obs)
        for full,values in report['peers'].items():
            if full!=report['own']:
                item=edge(own,node(full))
                item['session'].append(obs)
                item['readings'].extend(values)
    for item in edges.values():
        readings=item.pop('readings')
        item['samples']=len(readings)
        item['ms']=round(statistics.median(readings),3) if readings else None
    nodes=[KNOWN.get(k,dict(id=k,alias='',region='Unknown',role='Unverified')) for k in sorted(ids)]
    return dict(ts=max(x['ts'] for x in reports.values()),nodes=nodes,edges=list(edges.values()),
                observers=sorted(reports),source='Routes and sessions · TCP SRTT')



def collect():
    targets = json.loads(Path(os.environ["INVENTORY"]).read_bytes())
    if not targets or set(targets) != set(backend.LABELS):
        raise ValueError("Inventory must match OBSERVERS")
    if len({entry["id"] for entry in targets.values()}) != len(targets):
        raise ValueError("Duplicate observer identity")
    for name, entry in targets.items():
        if not (re.fullmatch(r"[A-Za-z0-9_-]+", name)
                and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", entry["host"])
                and backend.ID.fullmatch(entry["id"])):
            raise ValueError("Invalid observer configuration")

    now = int(time.time())
    reports = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        tasks = {pool.submit(read_observer,t):name for name,t in targets.items()}
        for task in concurrent.futures.as_completed(tasks):
            name = tasks[task]
            try:
                reports[name] = task.result()
            except Exception as error:
                logging.warning("Observer %s failed (%s)", name, type(error).__name__)

    missing = sorted(set(targets) - reports.keys())
    packet = {"status": dict(last_attempt=now, ok=sorted(reports), failed=missing,
                             message="Incomplete collection" if missing else "")}
    if reports:
        packet["graph"] = combine(reports, targets)
    backend.ingest(packet)
    if not reports:
        raise SystemExit("No observers available")


if __name__ == "__main__":
    collect()
