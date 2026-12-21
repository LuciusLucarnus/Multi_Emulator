#pragma once

#include <cstdint>

#include "polycore/gb/gb_bus.hpp"

// Flat 64 KiB test bus with tick counting and interrupt bookkeeping.
class TestBus : public polycore::gb::GBBus {
public:
    uint8_t mem[0x10000] = {};
    int ticks = 0;
    uint8_t pending = 0;      // returned by pending_interrupts() (IE & IF & 0x1F)
    uint8_t acked = 0;        // bits acknowledged through acknowledge_interrupt()
    bool pending_auto_clear = true;
    int stop_calls = 0;

    uint8_t read(uint16_t addr) override { return mem[addr]; }
    void write(uint16_t addr, uint8_t value) override { mem[addr] = value; }
    void tick() override { ++ticks; }
    uint8_t pending_interrupts() const override { return pending; }
    void acknowledge_interrupt(uint8_t bit) override {
        acked = static_cast<uint8_t>(acked | (1u << bit));
        if (pending_auto_clear) pending = static_cast<uint8_t>(pending & ~(1u << bit));
    }
    void cpu_stop() override { ++stop_calls; }
};

// Simple IrqSink that records which interrupt bits were requested.
class TestIrqSink : public polycore::gb::IrqSink {
public:
    uint8_t bits = 0;
    int count = 0;
    void request_irq(uint8_t bit) override {
        bits = static_cast<uint8_t>(bits | (1u << bit));
        ++count;
    }
    void clear() {
        bits = 0;
        count = 0;
    }
};
