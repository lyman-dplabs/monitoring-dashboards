#!/usr/bin/env python3
"""Run locally on an authorized observer. Outputs only pseudonymous identities."""
import base64
import collections
import gzip
import hashlib
import json
import re
import subprocess
import time
import urllib.request


def query(command, **args):
    body = json.dumps({'request':{'command':command,'args':{'p2p_network':'default',**args}}}).encode()
    req = urllib.request.Request('http://127.0.0.1:48080/api/query',body,{'Content-Type':'application/json'})
    with urllib.request.urlopen(req,timeout=5) as response:
        result = json.load(response)['response']
    if result['status']!='ok':
        raise RuntimeError(command)
    return result['info']


def identity(nid):
    if not re.fullmatch(r'(?:[a-fA-F0-9]{16})?[a-fA-F0-9]{64}',nid):
        raise ValueError('invalid NID')
    return hashlib.sha256(bytes.fromhex(nid[-64:])).hexdigest()


def sessions():
    return {identity(k):v for k,v in query('GetAllSessionsInfo').items() if int(v['size'])>0}


def sample():
    own, = {v['xid'] for v in query('GetHostNodeInfo')}
    raw = query('GetRoutePathInfo',path_type=1,target_nid='')['000000']
    paths = query('GetAllReachInfo')
    lookup = collections.defaultdict(set)
    for nid in [own]+[r['to_node'] for r in paths]:
        lookup[nid[-6:].lower()].add(identity(nid))
    names = {k:next(iter(v)) for k,v in lookup.items() if len(v)==1}
    ids = sorted(set(names.values()))
    index = {v:i for i,v in enumerate(ids)}
    routes = set()
    unresolved = set()
    for table in raw:
        for a,neighbors in table.items():
            for b in neighbors or []:
                if a not in names or b not in names:
                    unresolved.add(tuple(sorted((a,b))))
                elif names[a]!=names[b]:
                    routes.add(tuple(sorted((index[names[a]],index[names[b]]))))
    if not routes:
        raise ValueError('empty route response')
    before = sessions()
    sockets = collections.defaultdict(list)
    proc = subprocess.run(['ss','-HtinO','state','established'],capture_output=True,text=True,timeout=6,check=True)
    for line in proc.stdout.splitlines():
        fields = line.split()
        rtt = re.search(r'\brtt:([0-9.]+)/',line)
        if len(fields)>3 and rtt and float(rtt[1])>0:
            sockets[(fields[2],fields[3])].append(float(rtt[1]))
    peers = {}
    for peer,session in sessions().items():
        samples = []
        for conn in session.get('v2_sessions') or []:
            if conn not in (before.get(peer,{}).get('v2_sessions') or []):
                continue
            matches = sockets[(conn['src_ip_port'],conn['dest_ip_port'])]
            if len(matches)==1:
                samples.append(matches[0])
        peers[peer]=samples
    return dict(own=identity(own),ts=int(time.time()),ids=ids,routes=sorted(routes),
                peers=peers,unresolved=len(unresolved))


if __name__=='__main__':
    print(base64.b64encode(gzip.compress(json.dumps(sample()).encode())).decode())
