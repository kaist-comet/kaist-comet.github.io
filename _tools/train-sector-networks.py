#!/usr/bin/env python3
"""Trains the small neural networks behind the research figures on the home page.

    python3 _tools/train-sector-networks.py WORK_FOLDER        (PyTorch, NumPy and Node; about 10 minutes)

Output: lib/sector-weights.js, with 8-bit weights, used by lib/sector-networks.js.
The networks are made for small problems in the figures. They are not the models of our papers.

  cutChooser    scores cutting planes of a polygon. Learns from looking ahead a few rounds.
  cutFinder     finds violated capacity cuts in a relaxed routing plan. Learns from exact separation.
  routeBuilder  picks the next stop of a truck. Learns by reinforcement, without examples.
"""

import base64
import json
import pathlib
import subprocess
import sys

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

TOOLS = pathlib.Path(__file__).resolve().parent
OUTPUT = TOOLS.parent / 'lib' / 'sector-weights.js'
DEVICE = 'mps' if torch.backends.mps.is_available() else 'cuda' if torch.cuda.is_available() else 'cpu'


def data(folder, kind, count, seed, width):
    """Rows written by sector-training-data.mjs; they are kept in the work folder."""
    file = folder / f'{kind}-{count}-{seed}.bin'
    if not file.exists():
        subprocess.run(['node', TOOLS / 'sector-training-data.mjs', kind, str(count), str(seed), file], check=True)
    return torch.tensor(np.fromfile(file, dtype=np.float32).reshape(-1, width))


def descend(network, steps, rate, loss_of, report=lambda: ''):
    """Gradient descent on loss_of(), with a warm-up and a slow end."""
    optimizer = torch.optim.AdamW(network.parameters(), rate, weight_decay=1e-5)
    schedule = torch.optim.lr_scheduler.OneCycleLR(optimizer, rate, steps, pct_start=0.1)
    for step in range(steps):
        optimizer.zero_grad()
        loss_of().backward()
        nn.utils.clip_grad_norm_(network.parameters(), 1.0)
        optimizer.step()
        schedule.step()
        if (step + 1) % (steps // 5) == 0:
            with torch.no_grad():
                print(f'  step {step + 1}: {report()}', flush=True)


# ---------------------------------------- cutChooser

class CutChooser(nn.Module):
    def __init__(self, mean, std):
        super().__init__()
        self.one, self.two, self.out = nn.Linear(5, 6), nn.Linear(6, 6), nn.Linear(6, 1)
        self.mean, self.std = mean, std

    def forward(self, looks):
        x = torch.tanh(self.one((looks - self.mean) / self.std))
        return self.out(torch.tanh(self.two(x)))[..., 0]

    def weights(self):
        """The same network for looks that are not standardized, with the mean and spread for drawing."""
        state = self.state_dict()
        state['one.bias'] = state['one.bias'] - (state['one.weight'] * self.mean / self.std).sum(1)
        state['one.weight'] = state['one.weight'] / self.std
        return {**state, 'mean.bias': self.mean, 'std.bias': self.std}


def train_cut_chooser(folder):
    looks, gaps = (lambda rows: (rows[:, :20].reshape(-1, 4, 5), rows[:, 20:]))(data(folder, 'choices', 60000, 11, 24))
    test_looks, test_gaps = (lambda rows: (rows[:, :20].reshape(-1, 4, 5), rows[:, 20:]))(data(folder, 'choices', 6000, 12, 24))
    network = CutChooser(looks.reshape(-1, 5).mean(0), looks.reshape(-1, 5).std(0))

    def loss():
        batch = torch.randint(len(looks), (1024,))
        wanted = torch.softmax(-gaps[batch] / 0.08, 1)
        return -(wanted * torch.log_softmax(network(looks[batch]), 1)).sum(1).mean()

    def regret(scores):
        return (test_gaps.gather(1, scores.argmax(1, keepdim=True))[:, 0] - test_gaps.min(1).values).mean()

    descend(network, 6000, 1e-2, loss, lambda: f'gap lost: network {regret(network(test_looks)):.4f}, deepest cut {regret(test_looks[..., 0]):.4f}')
    return network.weights()


# ---------------------------------------- cutFinder

PLACES = 15


class CutFinder(nn.Module):
    def __init__(self, width=20, layers=4):
        super().__init__()
        self.inp, self.out = nn.Linear(4, width), nn.Linear(width, 1)
        self.own = nn.ModuleList(nn.Linear(width, width) for _ in range(layers))
        self.near = nn.ModuleList(nn.Linear(width, width, bias=False) for _ in range(layers))

    def forward(self, share, link):
        depot = torch.zeros_like(share)
        depot[:, 0] = 1
        h = torch.tanh(self.inp(torch.stack([depot, share, torch.ceil(share - 1e-5), link.sum(2) / 2], 2)))
        for own, near in zip(self.own, self.near):
            h = h + torch.tanh(own(h) + near(torch.bmm(link, h)))
        return self.out(h)[..., 0]


def merge_some(customers, share, link, side):
    """Merges random pairs on the same side of the cut, so that the network also sees coarse graphs."""
    share, link, side, count = share.clone(), link.clone(), side.clone(), len(share)
    alive = torch.arange(PLACES)[None] <= customers[:, None]
    times = (torch.rand(count) * (customers - 1)).long() * (torch.rand(count) < 0.75)
    for k in range(int(times.max())):
        pairs = (side[:, :, None] == side[:, None, :]) & alive[:, :, None] & alive[:, None, :]
        pairs[:, 0] = pairs[:, :, 0] = False
        pairs[:, range(PLACES), range(PLACES)] = False
        wish = (pairs * (link + 0.02) * torch.rand(count, PLACES, PLACES)).view(count, -1)
        chosen, rows = wish.argmax(1), torch.arange(count)[(wish.max(1).values > 0) & (k < times)]
        i, j = chosen[rows] // PLACES, chosen[rows] % PLACES
        share[rows, i] += share[rows, j]
        link[rows, i] += link[rows, j]
        link[rows, :, i] += link[rows, :, j]
        share[rows, j] = 0
        link[rows, j] = 0
        link[rows, :, j] = 0
        link[rows, i, i] = 0
        alive[rows, j] = False
    alive[:, 0] = False
    return share, link, side, alive


def train_cut_finder(folder):
    width = 1 + PLACES + PLACES * PLACES + PLACES

    def split(rows):
        return rows[:, 0].long(), rows[:, 1:1 + PLACES], rows[:, 1 + PLACES:-PLACES].reshape(-1, PLACES, PLACES), rows[:, -PLACES:]

    train, test = split(data(folder, 'cuts', 75000, 101, width)), split(data(folder, 'cuts', 6000, 202, width))
    network = CutFinder()

    def measure(part, batch):
        share, link, side, alive = merge_some(*(column[batch] for column in part))
        guess = network(share, link)
        loss = F.binary_cross_entropy_with_logits(guess, side, reduction='none')
        return (loss * alive).sum() / alive.sum(), (((guess > 0) == (side > 0.5)) & alive).sum() / alive.sum()

    descend(network, 6000, 4e-3, lambda: measure(train, torch.randint(len(train[0]), (512,)))[0],
            lambda: f'nodes on the right side of the cut: {measure(test, torch.arange(len(test[0])))[1]:.1%}')
    return {name.replace('.', '', 1) if name[:3] in ('own', 'nea') else name: value for name, value in network.state_dict().items()}


# ---------------------------------------- routeBuilder

WIDTH, HEADS, LAYERS = 32, 4, 2


def normalize(h):
    return (h - h.mean(-1, keepdim=True)) / (h.var(-1, keepdim=True, unbiased=False) + 1e-5).sqrt()


def heads(h):
    return h.view(*h.shape[:-1], HEADS, WIDTH // HEADS).transpose(-2, -3)


class RouteBuilder(nn.Module):
    """A small attention model (after Kool, van Hoof and Welling, 2019)."""

    def __init__(self):
        super().__init__()
        self.depot, self.inp = nn.Linear(2, WIDTH), nn.Linear(3, WIDTH)
        for l in range(LAYERS):
            for name in 'qkv':
                self.add_module(f'{name}{l}', nn.Linear(WIDTH, WIDTH, bias=False))
            self.add_module(f'o{l}', nn.Linear(WIDTH, WIDTH))
            self.add_module(f'f{l}', nn.Linear(WIDTH, 2 * WIDTH))
            self.add_module(f'g{l}', nn.Linear(2 * WIDTH, WIDTH))
        self.ctx, self.do = nn.Linear(2 * WIDTH + 1, WIDTH), nn.Linear(WIDTH, WIDTH)
        self.dk, self.dv, self.key = (nn.Linear(WIDTH, WIDTH, bias=False) for _ in range(3))

    def attend(self, query, keys, values, mask=0):
        chances = F.softmax(query @ keys.transpose(-1, -2) / (WIDTH // HEADS) ** 0.5 + mask, -1)
        return (chances @ values).transpose(1, 2).flatten(2)

    def encode(self, places, share):
        h = torch.cat([self.depot(places[:, :1]), self.inp(torch.cat([places, share[..., None]], 2)[:, 1:])], 1)
        for l in range(LAYERS):
            layer, calm = lambda name: self.get_submodule(f'{name}{l}'), normalize(h)
            h = h + layer('o')(self.attend(*(heads(layer(name)(calm)) for name in 'qkv')))
            h = h + layer('g')(F.relu(layer('f')(normalize(h))))
        return normalize(h)

    def drive(self, places, share, samples, likely=False):
        """Lengths of sampled plans, and the logarithm of the chance of each."""
        count, n, _ = places.shape
        h = self.encode(places, share)
        mean, keys, values, goals = h.mean(1, keepdim=True).expand(count, samples, WIDTH), heads(self.dk(h)), heads(self.dv(h)), self.key(h)
        at = torch.zeros(count, samples, dtype=torch.long, device=h.device)
        free, length, chance = (torch.full((count, samples), v, device=h.device) for v in (1.0, 0.0, 0.0))
        waiting = torch.ones(count, samples, n, dtype=torch.bool, device=h.device)
        waiting[..., 0] = False
        everywhere = places[:, None].expand(count, samples, n, 2)
        here = everywhere[:, :, 0]
        for step in range(2 * n):
            done = ~waiting.any(-1)
            if step % 3 == 0 and bool((done & (at == 0)).all()):
                break
            open_ = waiting & (share[:, None] <= free[..., None] + 1e-6)
            open_[..., 0] = (at != 0) | done
            mask = torch.where(open_, 0.0, -1e9)
            now = h.gather(1, at[..., None].expand(count, samples, WIDTH))
            query = self.do(self.attend(heads(self.ctx(torch.cat([now, mean, free[..., None]], 2))), keys, values, mask[:, None]))
            logs = F.log_softmax(10 * torch.tanh(query @ goals.transpose(1, 2) / WIDTH ** 0.5) + mask, -1)
            to = logs.argmax(-1) if likely else torch.multinomial(logs.exp().view(-1, n), 1).view(count, samples)
            chance = chance + logs.gather(2, to[..., None])[..., 0] * ~(done & (at == 0))
            there = everywhere.gather(2, to[..., None, None].expand(count, samples, 1, 2))[:, :, 0]
            length, here = length + (there - here).norm(dim=-1), there
            free = torch.where(to == 0, 1.0, free - share.gather(1, to))
            waiting, at = waiting & ~F.one_hot(to, n).bool(), to
        return length, chance


def train_route_builder(_):
    network = RouteBuilder().to(DEVICE)

    def problems(count, customers):
        places = torch.rand(count, customers + 1, 2, device=DEVICE) * torch.tensor([1.0, 0.75], device=DEVICE)
        demand = torch.randint(1, 10, (count, customers + 1), device=DEVICE).float()
        demand[:, 0] = 0
        capacity = torch.ceil(demand.sum(1) / (2.6 + torch.rand(count, device=DEVICE)))
        return places, demand / capacity[:, None]

    test = problems(1000, 13)

    def loss():  # reinforcement: plans shorter than the average plan for the same problem become more likely
        length, chance = network.drive(*problems(256, int(torch.randint(10, 16, (1,)))), 16)
        return ((length - length.mean(1, keepdim=True)).detach() * chance).mean()

    descend(network, 8000, 1.5e-3, loss, lambda: f'length: most likely plan {network.drive(*test, 1, True)[0].mean():.3f}, '
            f'best of 32 plans {network.drive(*test, 32)[0].min(1).values.mean():.3f}')
    return network.cpu().state_dict()


# ---------------------------------------- Output

def pack(state):
    """Layers with 8-bit weights in base64, one scale for each matrix, and plain biases."""
    layers = {}
    for name, value in state.items():
        layer, kind = name.rsplit('.', 1)
        values = value.numpy()
        if kind == 'weight':
            scale = float(f'{abs(values).max() / 127:.6g}')
            text = base64.b64encode(np.rint(values / scale).clip(-127, 127).astype(np.int8).tobytes()).decode()
            layers.setdefault(layer, {}).update(rows=values.shape[0], columns=values.shape[1], scale=scale, data=text)
        else:
            layers.setdefault(layer, {})['bias'] = [float(f'{v:.4g}') for v in values.ravel()]
    return layers


def main():
    folder = pathlib.Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    networks = {}
    for name, train in {'cutChooser': train_cut_chooser, 'cutFinder': train_cut_finder, 'routeBuilder': train_route_builder}.items():
        print(name, flush=True)
        torch.manual_seed(1)
        networks[name] = pack(train(folder))
    OUTPUT.write_text('// Written by _tools/train-sector-networks.py. Run that script instead of editing this file.\n'
                      f'export const weights = {json.dumps(networks, separators=(",", ":"))};\n')
    print(f'wrote {OUTPUT.name}, {OUTPUT.stat().st_size / 1000:.0f} KB')


if __name__ == '__main__':
    main()
