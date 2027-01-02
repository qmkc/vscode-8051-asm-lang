; A program to watch in the Machine panel.
;
;   - counts 0-9 on a seven-segment display wired to P1 (common cathode)
;   - shows the same count in binary on LEDs wired to P2 (lit by 0)
;   - greets on the serial port, then prints the digit while P3.2 is
;     held low: click that pin in the panel, as if pressing a button
;   - runs timer 0 and uses the stack, so those move too

        ORG     0
        LJMP    START

        ORG     30H
START:  MOV     SP,#5FH
        MOV     SCON,#50H       ; serial mode 1, receiver on
        MOV     TMOD,#21H       ; timer 1: baud rate, timer 0: 16-bit
        MOV     TH1,#0FDH
        SETB    TR1
        SETB    TR0
        MOV     DPTR,#HELLO
        LCALL   PUTS
        MOV     R7,#0           ; the digit

LOOP:   MOV     A,R7
        MOV     DPTR,#DIGITS
        MOVC    A,@A+DPTR
        MOV     P1,A            ; segments a-g on P1.0-P1.6
        MOV     A,R7
        CPL     A
        MOV     P2,A            ; LEDs light on 0
        MOV     40H,R7          ; and a copy in RAM
        JB      P3.2,WAIT       ; button not pressed
        MOV     A,R7
        ADD     A,#'0'
        LCALL   PUTC
WAIT:   LCALL   DELAY
        INC     R7
        CJNE    R7,#10,LOOP
        MOV     R7,#0
        SJMP    LOOP

; Sends the zero-terminated text at DPTR.
PUTS:   CLR     A
        MOVC    A,@A+DPTR
        JZ      PUTS1
        LCALL   PUTC
        INC     DPTR
        SJMP    PUTS
PUTS1:  RET

; Sends the character in A.
PUTC:   MOV     SBUF,A
        JNB     TI,$
        CLR     TI
        RET

DELAY:  MOV     R6,#200
DELAY1: MOV     R5,#250
DELAY2: DJNZ    R5,DELAY2
        DJNZ    R6,DELAY1
        RET

HELLO:  DB      'Hello from the 8051!', 0DH, 0AH, 0
DIGITS: DB      3FH, 06H, 5BH, 4FH, 66H, 6DH, 7DH, 07H, 7FH, 6FH

        END
