#!/usr/bin/perl
# bounded.pl SECONDS COMMAND [ARGUMENT...]: COMMAND run with a hard limit, as macOS has no
# timeout(1). Past SECONDS it is killed (SIGKILL: no handler or authorization wait outlives it)
# and this exits 124, saying so on stderr; otherwise it exits as COMMAND did (128 + its signal
# when one ended it). For the macOS workflow's relay steps, around every security and sudo call:
# run under sudo itself (sudo -n perl bounded.pl ...) it kills the root command it started.
use strict;
use warnings;

my $limit = shift @ARGV;
die "bounded.pl: SECONDS COMMAND [ARGUMENT...]\n" unless defined $limit && $limit =~ /^[0-9]+$/ && @ARGV;

my $pid = fork();
die "bounded.pl: fork: $!\n" unless defined $pid;
if ($pid == 0) {
    no warnings 'exec';
    exec { $ARGV[0] } @ARGV or do { print STDERR "bounded.pl: $ARGV[0]: $!\n"; exit 127 };
}

local $SIG{ALRM} = sub {
    kill 'KILL', $pid;
    waitpid $pid, 0;
    print STDERR "bounded.pl: killed after ${limit} s: @ARGV\n";
    exit 124;
};
alarm $limit;
waitpid $pid, 0;
alarm 0;
exit(($? & 127) ? 128 + ($? & 127) : $? >> 8);
